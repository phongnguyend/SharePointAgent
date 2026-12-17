using System.ClientModel.Primitives;
using Azure.AI.OpenAI;
using System.Text.Json;
using System.Net;
using System.IO.Pipelines;
using System.Net.Http.Json;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SharePointAgent.Api;
using SharePointAgent.Application;
using SharePointAgent.Domain;
using SharePointAgent.Infrastructure;
using Xunit;

namespace SharePointAgent.Tests;

public sealed class VideoPlaygroundTests
{
    [Theory]
    [InlineData(AppRoles.User)]
    [InlineData(AppRoles.GlobalReaderAdmin)]
    public async Task RequiresGlobalAdminForEveryOperation(string role)
    {
        await using var app = await CreateApp(role);
        using var client = app.GetTestClient();
        var path = "/api/admin/video-playground/wan21/jobs/" + Guid.NewGuid().ToString("N");
        foreach (var route in new[] { "/api/admin/video-playground/options", "/api/admin/video-playground/studio/prompt?engine=screens",
            path, path + "/content", path + "/stream" })
        {
            using var response = await client.GetAsync(route);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.True(response.Headers.CacheControl!.NoStore);
        }
        using var create = await client.PostAsJsonAsync("/api/admin/video-playground/wan21/jobs", new { prompt = "boat" });
        using var delete = await client.DeleteAsync(path);
        Assert.Equal(HttpStatusCode.Forbidden, create.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, delete.StatusCode);
        using var plan = await client.PostAsJsonAsync("/api/admin/video-playground/studio/plan", new VideoBrief("demo", "screens"));
        Assert.Equal(HttpStatusCode.Forbidden, plan.StatusCode);
        using var presenter = await client.PostAsJsonAsync("/api/admin/video-playground/longcat/jobs/presenter", new { profile = "male", pcm = "AAAA" });
        Assert.Equal(HttpStatusCode.Forbidden, presenter.StatusCode);
    }

    [Fact]
    public async Task UnconfiguredModelReturnsConflictAndUnknownModelIsRejected()
    {
        await using var app = await CreateApp(AppRoles.GlobalAdmin);
        using var client = app.GetTestClient();
        using var missing = await client.PostAsJsonAsync("/api/admin/video-playground/wan21/jobs", new { prompt = "boat" });
        using var unknown = await client.PostAsJsonAsync("/api/admin/video-playground/arbitrary/jobs", new { prompt = "boat" });
        Assert.Equal(HttpStatusCode.Conflict, missing.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
    }

    [Theory]
    [InlineData("longcat")]
    [InlineData("musetalk")]
    public async Task PresenterUsesItsOwnRouteAndKey(string model)
    {
        using var handler = new Handler();
        await using var app = await CreateApp(AppRoles.GlobalAdmin, handler);
        using var client = app.GetTestClient();
        using var result = await client.PostAsJsonAsync($"/api/admin/video-playground/{model}/jobs/presenter",
            new { profile = "female", pcm = "AQI=", portrait = new string('A', 700000) });
        result.EnsureSuccessStatusCode();
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task Ltx2UsesDedicatedCredentialsAndAdvertisesAudio()
    {
        using var handler = new Handler();
        await using var app = await CreateApp(AppRoles.GlobalAdmin, handler);
        using var client = app.GetTestClient();
        var options = await client.GetFromJsonAsync<System.Text.Json.JsonElement>("/api/admin/video-playground/options");
        var model = options.GetProperty("models").EnumerateArray().Single(item => item.GetProperty("id").GetString() == "ltx2");
        Assert.True(model.GetProperty("configured").GetBoolean());
        Assert.True(model.GetProperty("audio").GetBoolean());
        Assert.False(model.GetProperty("streaming").GetBoolean());
        using var response = await client.PostAsJsonAsync("/api/admin/video-playground/ltx2/jobs", new { prompt = "bell" });
        response.EnsureSuccessStatusCode();
        using var presenter = await client.PostAsJsonAsync("/api/admin/video-playground/ltx2/jobs/presenter", new { profile = "female", pcm = new string('A', 640000) });
        Assert.Equal(HttpStatusCode.MethodNotAllowed, presenter.StatusCode);
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task ProxyUsesServerCredentialsAndAuthenticatedOwnerAndStreamsBytes()
    {
        using var handler = new Handler();
        await using var app = await CreateApp(AppRoles.GlobalAdmin, handler);
        using var client = app.GetTestClient();
        client.DefaultRequestHeaders.Add("X-Video-Owner", "forged-owner");
        using var response = await client.GetAsync("/api/admin/video-playground/self-forcing/jobs/0123456789abcdef0123456789abcdef/stream");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/x-ndjson", response.Content.Headers.ContentType!.MediaType);
        Assert.Contains("frame", await response.Content.ReadAsStringAsync());
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task ProxyDeliversFramesBeforeUpstreamCompletes()
    {
        var pipe = new Pipe();
        using var handler = new Handler(pipe.Reader.AsStream());
        await using var app = await CreateApp(AppRoles.GlobalAdmin, handler);
        using var client = app.GetTestClient();
        try
        {
            await pipe.Writer.WriteAsync(Encoding.UTF8.GetBytes("{\"type\":\"frame\"}\n"));
            using var response = await client.GetAsync(
                "/api/admin/video-playground/self-forcing/jobs/0123456789abcdef0123456789abcdef/stream",
                HttpCompletionOption.ResponseHeadersRead).WaitAsync(TimeSpan.FromSeconds(5));
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync());
            Assert.Equal("{\"type\":\"frame\"}", await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5)));
        }
        finally
        {
            await pipe.Writer.CompleteAsync();
        }
    }

    [Fact]
    public async Task StudioValidatesBriefAndReturnsAnOrderedPlan()
    {
        await using var app = await CreateApp(AppRoles.GlobalAdmin);
        using var client = app.GetTestClient();
        const string path = "/api/admin/video-playground/studio/plan";
        foreach (var brief in new[] { new VideoBrief(" ", "screens"), new VideoBrief(new string('a', 32001), "screens"), new VideoBrief("boat", "unknown"), new VideoBrief("boat", "screens", "unknown") })
        {
            using var invalid = await client.PostAsJsonAsync(path, brief);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }
        using var response = await client.PostAsJsonAsync(path, new VideoBrief("boat", "screens"));
        response.EnsureSuccessStatusCode();
        using var local = await client.PostAsJsonAsync(path, new VideoBrief("boat", "screens", "gemma"));
        local.EnsureSuccessStatusCode();
        using var qwen = await client.PostAsJsonAsync(path, new VideoBrief("boat", "screens", "qwen4"));
        qwen.EnsureSuccessStatusCode();
        var plan = await response.Content.ReadFromJsonAsync<StudioPlan>();
        Assert.True(VideoDirector.Valid(plan));
        Assert.Equal("Harbour", plan!.Scenes[0].Title);
        Assert.False(VideoDirector.Valid(plan with { Scenes = [plan.Scenes[0]] }));
        Assert.False(VideoDirector.Valid(plan with { Scenes = [plan.Scenes[0], plan.Scenes[1] with { Seconds = 0 }] }));
        Assert.True(response.Headers.CacheControl!.NoStore);
    }

    [Fact]
    public async Task StudioPreviewMatchesInitialDirectorRequestWithoutCallingModel()
    {
        var brief = new VideoBrief("Private content", "self-forcing");
        var story = await new Director().PlanAsync(brief, default);
        var chat = new PlanningChat(JsonSerializer.Serialize(story));
        var director = new VideoDirector(chat);
        await using var app = await CreateApp(AppRoles.GlobalAdmin, director: director);
        using var client = app.GetTestClient();
        const string path = "/api/admin/video-playground/studio/prompt?engine=";
        using var invalid = await client.GetAsync(path + "unknown");
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var response = await client.GetAsync(path + brief.Engine);
        Assert.True(response.Headers.CacheControl!.NoStore);
        var preview = await response.Content.ReadFromJsonAsync<DirectorPrompt>();
        Assert.Equal(0, chat.Calls);
        await director.PlanAsync(brief, default);
        Assert.Equal(chat.Instructions, preview!.SystemPrompt);
        Assert.Equal(1, chat.Calls);
        Assert.Contains(preview.ValidationRules, chat.Instructions);
        Assert.Contains("48 and 64 characters", preview.ValidationRules);
        Assert.Contains("15 digits total", preview.ValidationRules);
        Assert.Contains("At least one pie value must be positive", preview.ValidationRules);
        Assert.Equal(16_000, preview.MaxOutputTokens);
        Assert.Contains(preview.Schema.GetRawText(), preview.SystemPrompt);
        Assert.DoesNotContain(brief.Prompt!, preview.SystemPrompt);
    }

    [Fact]
    public async Task StudioUsesStructuredPlanningAndRejectsTruncatedResponses()
    {
        var brief = new VideoBrief("Two shots", "wan21");
        var story = await new Director().PlanAsync(brief, default);
        var json = System.Text.Json.JsonSerializer.Serialize(story);
        var client = new PlanningChat(json);
        var result = await new VideoDirector(client).PlanAsync(brief, default);
        Assert.Equal("Open water", result.Scenes[1].Title);
        Assert.False(result.Scenes[0].ShowPresenter);
        Assert.True(result.Scenes[1].ShowPresenter);
        Assert.Contains("showPresenter", client.Instructions);
        Assert.Contains("wan21", client.Instructions);
        Assert.Equal(brief.Prompt, client.UserMessage);
        await Assert.ThrowsAsync<StoryboardException>(() =>
            new VideoDirector(new PlanningChat(json, true)).PlanAsync(brief, default));
        await Assert.ThrowsAsync<StoryboardException>(() =>
            new VideoDirector(new PlanningChat("invalid")).PlanAsync(brief, default));
    }

    [Fact]
    public async Task StudioPlansDynamicScreensAndRejectsInvalidGeometry()
    {
        var brief = new VideoBrief("A dashboard and a walkthrough", "screens");
        var plan = await new Director().PlanAsync(brief, default);
        var block = new ScreenBlock("metric", 1, 2, "A", "10");
        var layout = new ScreenComposition("forest", "rows",
            [block, new("panel", 1, 1, "B", "20"), new("step", 2, 1, "C", "30"), new("note", 2, 2, "D", "40")]);
        var first = plan.Scenes[0] with { Composition = layout };
        plan = plan with { Scenes = [first, plan.Scenes[1]] };
        var client = new PlanningChat(System.Text.Json.JsonSerializer.Serialize(plan));
        var result = await new VideoDirector(client).PlanAsync(brief, default);
        Assert.Contains("dynamic", client.Instructions);
        Assert.Equal(layout.Blocks, result.Scenes[0].Composition!.Blocks);
        Assert.Single(result.Scenes[1].Composition.Blocks);

        foreach (var invalid in new ScreenComposition?[]
        {
            null, layout with { Theme = "url" }, layout with { Reveal = "script" },
            layout with { Blocks = [] }, layout with { Blocks = [block with { Label = "" }] }, layout with { Blocks = [block, block, block, block] },
            layout with { Blocks = [block, block with { Row = 3 }, block, block] },
            layout with { Blocks = [block with { Weight = 0 }, .. layout.Blocks.Skip(1)] },
            layout with { Blocks = [block with { Kind = "html" }, .. layout.Blocks.Skip(1)] }
        })
        {
            Assert.False(VideoDirector.Valid(plan with { Scenes = [first with { Composition = invalid! }, plan.Scenes[1]] }));
        }
    }

    [Fact]
    public async Task StudioValidatesAnimatedComponents()
    {
        var brief = new VideoBrief("Show my figures", "screens");
        var story = await new Director().PlanAsync(brief, default);
        var scene = story.Scenes[0];
        var block = new ScreenBlock("bar", 1, 1, "Sales", "USD", [new("Jan", "0"), new("Feb", "15.60")]);
        StudioPlan Plan(params ScreenBlock[] blocks) => story with
        {
            Scenes = [scene with { Composition = scene.Composition with { Blocks = blocks } }, story.Scenes[1]]
        };

        foreach (var kind in new[] { "bar", "line", "area", "pie", "timeline", "diagram", "dashboard" })
        {
            Assert.True(VideoDirector.Valid(Plan(block with { Kind = kind })));
            Assert.False(VideoDirector.Valid(Plan(block with { Kind = kind, Entries = [] })));
        }
        var counter = block with { Kind = "counter", Value = "GBP 1,250.50", Entries = [] };
        Assert.True(VideoDirector.Valid(Plan(counter, block)));
        Assert.False(VideoDirector.Valid(Plan(counter with { Value = "10 to 20" })));
        Assert.False(VideoDirector.Valid(Plan(block, block, block)));
        Assert.False(VideoDirector.Valid(Plan(block, counter with { Row = 2 }, counter with { Row = 3 })));
        Assert.False(VideoDirector.Valid(Plan(block with { Entries = [new("A", "20%"), new("B", "30")] })));
        Assert.False(VideoDirector.Valid(Plan(block with { Kind = "pie", Entries = [new("A", "0"), new("B", "0.0")] })));
        var chat = new PlanningChat(System.Text.Json.JsonSerializer.Serialize(Plan(block)));
        var result = await new VideoDirector(chat).PlanAsync(brief, default);
        Assert.Equal("15.60", result.Scenes[0].Composition.Blocks[0].Entries![1].Value);
        Assert.Contains("timeline", chat.Instructions);
    }

    [Fact]
    public async Task StudioPlansNarrationCuesAndTransitions()
    {
        var brief = new VideoBrief("Reveal one milestone at a time", "screens");
        var story = await new Director().PlanAsync(brief, default);
        var block = new ScreenBlock("timeline", 1, 1, "Route", "Today",
            [new("Start", "Harbour", "leave the harbour"), new("Finish", "Bay", "reach the bay")], "Our route");
        var layout = new ScreenComposition("ocean", "sequence", [block], "slide");
        StudioPlan Plan(ScreenComposition composition) => story with
        {
            Scenes = [story.Scenes[0] with { Composition = composition, Narration = "Our route. We leave the harbour and reach the bay." },
                story.Scenes[1]]
        };
        var chat = new PlanningChat(System.Text.Json.JsonSerializer.Serialize(Plan(layout)));
        var result = await new VideoDirector(chat).PlanAsync(brief, default);
        Assert.Contains("cue", chat.Instructions);
        Assert.Equal("slide", result.Scenes[0].Composition.Transition);
        Assert.Equal("reach the bay", result.Scenes[0].Composition.Blocks[0].Entries![1].Cue);
        Assert.True(VideoDirector.Valid(Plan(layout with { Transition = "zoom" })));
        Assert.False(VideoDirector.Valid(Plan(layout with { Transition = "unknown" })));
        Assert.False(VideoDirector.Valid(Plan(layout with { Blocks = [block with { Cue = new string('x', 101) }] })));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StudioSendsStrictStoryboardSchema(bool azure)
    {
        var brief = new VideoBrief("A dashboard", "screens");
        var plan = await new Director().PlanAsync(brief, default);
        using var handler = new DirectorHandler(plan);
        using var http = new HttpClient(handler);
        var transport = new HttpClientPipelineTransport(http);
        var client = azure
            ? new AzureOpenAIClient(new Uri("https://director.test"), new Azure.AzureKeyCredential("test"),
                new AzureOpenAIClientOptions { Transport = transport }).GetChatClient("test")
            : new OpenAI.Chat.ChatClient("gemma", new System.ClientModel.ApiKeyCredential("test"),
                new OpenAI.OpenAIClientOptions { Transport = transport, Endpoint = new Uri("https://director.test/v1") });
        await new VideoDirector(client.AsIChatClient()).PlanAsync(brief, default);
        var format = handler.Format.GetProperty("json_schema");
        Assert.True(format.GetProperty("strict").GetBoolean());
        var schema = format.GetProperty("schema");
        AssertStrictSchema(schema);
        Assert.Contains(StoryboardSchema.ForEngine("screens").GetRawText(), handler.Instructions);
        var scene = schema.GetProperty("properties").GetProperty("scenes").GetProperty("items").GetProperty("properties");
        var layout = scene.GetProperty("composition").GetProperty("properties");
        Assert.Equal(new[] { "ocean", "forest", "plum" }, layout.GetProperty("theme").GetProperty("enum").Deserialize<string[]>());
        var block = layout.GetProperty("blocks").GetProperty("items").GetProperty("properties");
        Assert.Equal("array", block.GetProperty("entries").GetProperty("type").GetString());
        Assert.Contains("dashboard", block.GetProperty("kind").GetProperty("enum").Deserialize<string[]>()!);
        Assert.Equal(new[] { 1, 2, 3 }, block.GetProperty("row").GetProperty("enum").Deserialize<int[]>());
    }

    [Theory]
    [InlineData("screens", 90, 91)]
    [InlineData("wan21", 10, 60)]
    [InlineData("ltx2", 30, 60)]
    [InlineData("self-forcing", 60, 10)]
    public void StoryboardConstrainsDurationByEngine(string engine, int allowed, int excluded)
    {
        var scene = StoryboardSchema.ForEngine(engine).GetProperty("properties").GetProperty("scenes").GetProperty("items");
        var seconds = scene.GetProperty("properties").GetProperty("seconds").GetProperty("enum").Deserialize<int[]>()!;
        Assert.Contains(allowed, seconds);
        Assert.DoesNotContain(excluded, seconds);
    }

    [Fact]
    public async Task StudioRecoversFromSchemaRejectionWithoutChangingDirector()
    {
        var brief = new VideoBrief("Test", "screens");
        using var handler = new DirectorHandler(await new Director().PlanAsync(brief, default), true);
        using var http = new HttpClient(handler);
        var client = new AzureOpenAIClient(new Uri("https://director.test"), new Azure.AzureKeyCredential("test"),
            new AzureOpenAIClientOptions { Transport = new HttpClientPipelineTransport(http) });
        var plan = await new VideoDirector(client.GetChatClient("test").AsIChatClient()).PlanAsync(brief, default);
        Assert.True(VideoDirector.Valid(plan));
        Assert.Equal(2, handler.Calls);
        Assert.NotEqual("json_schema", handler.Format.GetProperty("type").GetString());
        Assert.Contains(StoryboardRules.Instructions, handler.Instructions);
        Assert.Contains(StoryboardSchema.ForEngine("screens").GetRawText(), handler.Instructions);
    }

    [Fact]
    public async Task StudioCorrectsOneInvalidSceneAndReportsPersistentErrorsSafely()
    {
        var brief = new VideoBrief("Private brief", "screens");
        var plan = await new Director().PlanAsync(brief, default);
        var scene = plan.Scenes[1];
        var invalid = scene.Composition with { Blocks = [new ScreenBlock("bar", 1, 1, "Private", "USD", [])] };
        var bad = JsonSerializer.Serialize(plan with { Scenes = [plan.Scenes[0], scene with { Composition = invalid }] });
        var chat = new PlanningChat(bad, corrected: JsonSerializer.Serialize(plan));
        var result = await new VideoDirector(chat).PlanAsync(brief, default);
        Assert.Equal(2, chat.Calls);
        Assert.Contains("Scene 2 item 1", chat.Instructions);
        Assert.Equal(brief.Prompt, chat.UserMessage);
        Assert.True(VideoDirector.Valid(result));

        var broken = new PlanningChat(bad);
        await using var app = await CreateApp(AppRoles.GlobalAdmin, director: new VideoDirector(broken));
        using var client = app.GetTestClient();
        using var response = await client.PostAsJsonAsync("/api/admin/video-playground/studio/plan", brief);
        var message = await response.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
        Assert.Equal(2, broken.Calls);
        Assert.Contains("Scene 2 item 1", message);
        Assert.DoesNotContain("Private", message);
    }

    [Theory]
    [InlineData("context_length_exceeded", "context limit")]
    [InlineData("max_completion_tokens is too large", "output token budget")]
    public async Task StudioDistinguishesTokenLimits(string reason, string expected)
    {
        var brief = new VideoBrief("Full original brief", "screens");
        using var handler = new DirectorHandler(await new Director().PlanAsync(brief, default), rejection: reason);
        using var http = new HttpClient(handler);
        var client = new AzureOpenAIClient(new Uri("https://director.test"), new Azure.AzureKeyCredential("test"),
            new AzureOpenAIClientOptions { Transport = new HttpClientPipelineTransport(http) });
        var director = new VideoDirector(client.GetChatClient("test").AsIChatClient());
        var error = await Assert.ThrowsAsync<StoryboardException>(() => director.PlanAsync(brief, default));
        Assert.Contains(expected, error.Message);
        Assert.Equal(new[] { 16000, 8000 }, handler.Budgets);
        Assert.DoesNotContain(brief.Prompt!, error.Message);

        var truncated = new PlanningChat("{}", true);
        error = await Assert.ThrowsAsync<StoryboardException>(() => new VideoDirector(truncated).PlanAsync(brief, default));
        Assert.Contains("stopped at a token limit", error.Message);
        Assert.Equal(2, truncated.Calls);
        Assert.Equal(brief.Prompt, truncated.UserMessage);
    }

    private sealed class DirectorHandler(StudioPlan plan, bool rejectSchema = false, string? rejection = null) : HttpMessageHandler
    {
        public int Calls { get; private set; }

        public List<int> Budgets { get; } = [];

        public JsonElement Format { get; private set; }

        public string Instructions { get; private set; } = "";

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            Format = body.RootElement.GetProperty("response_format").Clone();
            Instructions = body.RootElement.GetProperty("messages")[0].GetProperty("content").GetString()!;
            Calls++;
            if (rejection is not null)
            {
                var root = body.RootElement;
                Budgets.Add(root.TryGetProperty("max_completion_tokens", out var budget)
                    ? budget.GetInt32() : root.GetProperty("max_tokens").GetInt32());
                return new HttpResponseMessage(HttpStatusCode.BadRequest)
                {
                    Content = JsonContent.Create(new { error = new { code = "invalid_request", message = rejection } })
                };
            }
            if (rejectSchema && Calls == 1)
            {
                return new HttpResponseMessage(HttpStatusCode.BadRequest)
                {
                    Content = JsonContent.Create(new { error = new { code = "invalid_json_schema", message = "Invalid response_format schema" } })
                };
            }
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new
                {
                    id = "chatcmpl-studio", created = 1700000000, model = "test", @object = "chat.completion",
                    choices = new[] { new { index = 0, finish_reason = "stop",
                        message = new { role = "assistant", content = JsonSerializer.Serialize(plan) } } }
                })
            };
        }
    }

    [Fact]
    public async Task StudioAcceptsOptionalPresentationFieldsWithoutRegeneratingTheStoryboard()
    {
        var brief = new VideoBrief("Six screens", "screens");
        var scene = (await new Director().PlanAsync(brief, default)).Scenes[0];
        var layout = scene.Composition with
        {
            Blocks = [
                new("note", 1, 1, "", "Keep the exact amount."),
                new("step", 1, 1, "Review", ""),
                new("bar", 2, 1, "Balances", null!,
                    [new("A", "12.50", null!), new("B", "31.75", new string('b', 101))], new string('a', 101))
            ]
        };
        var scenes = Enumerable.Repeat(scene, 6).ToArray();
        scenes[5] = scene with { Composition = layout };
        var chat = new PlanningChat(JsonSerializer.Serialize(new StudioPlan("Review", "en-GB", scenes)));
        var plan = await new VideoDirector(chat).PlanAsync(brief, default);
        Assert.Equal(1, chat.Calls);
        Assert.Equal(scene.Narration, plan.Scenes[5].Narration);
        var blocks = plan.Scenes[5].Composition.Blocks;
        Assert.Equal("Keep the exact amount.", blocks[0].Value);
        Assert.Equal("Review", blocks[1].Label);
        Assert.Empty(blocks[2].Value);
        Assert.Empty(blocks[2].Cue);
        Assert.All(blocks[2].Entries!, entry => Assert.Empty(entry.Cue));
        Assert.Equal("12.50", blocks[2].Entries![0].Value);
    }

    [Theory]
    [InlineData("metric", "", "10", "missing its label")]
    [InlineData("counter", "Amount", " ", "missing its value")]
    [InlineData("note", " ", "", "needs text")]
    [InlineData("panel", "Title", "12345678901234567890123456789012345678901234567890123456789012345", "value exceeds 64")]
    public async Task StudioReportsTheExactInvalidField(string kind, string label, string value, string issue)
    {
        var brief = new VideoBrief("Six screens", "screens");
        var scene = (await new Director().PlanAsync(brief, default)).Scenes[0];
        var scenes = Enumerable.Repeat(scene, 6).ToArray();
        var block = scene.Composition.Blocks[0];
        scenes[5] = scene with
        {
            Composition = scene.Composition with { Blocks = [block, block, new(kind, 2, 1, label, value)] }
        };
        var chat = new PlanningChat(JsonSerializer.Serialize(new StudioPlan("Review", "en-GB", scenes)));
        var error = await Assert.ThrowsAsync<StoryboardException>(() => new VideoDirector(chat).PlanAsync(brief, default));
        Assert.Contains("Scene 6 item 3", error.Message);
        Assert.Contains(issue, error.Message);
        Assert.Equal(2, chat.Calls);
    }

    private static void AssertStrictSchema(JsonElement node)
    {
        if (node.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in node.EnumerateArray())
            {
                AssertStrictSchema(item);
            }
        }
        if (node.ValueKind != JsonValueKind.Object)
        {
            return;
        }
        Assert.False(node.TryGetProperty("default", out _), "Schema contains a default keyword");
        if (node.TryGetProperty("properties", out var properties))
        {
            Assert.True(node.TryGetProperty("additionalProperties", out var extra) && !extra.GetBoolean(), "Missing additionalProperties");
            Assert.Equal(properties.EnumerateObject().Select(p => p.Name).Order(),
                node.GetProperty("required").EnumerateArray().Select(p => p.GetString()).Order());
        }
        foreach (var property in node.EnumerateObject())
        {
            AssertStrictSchema(property.Value);
        }
    }

    private sealed class PlanningChat(string json, bool truncated = false, string? corrected = null) : IChatClient
    {
        public int Calls { get; private set; }

        public string Instructions { get; private set; } = "";

        public string UserMessage { get; private set; } = "";

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default)
        {
            var input = messages.ToArray();
            Instructions = input.First().Text;
            UserMessage = input.Last().Text;
            Calls++;
            return Task.FromResult(new ChatResponse(new ChatMessage(ChatRole.Assistant, Calls > 1 ? corrected ?? json : json))
            {
                FinishReason = truncated ? ChatFinishReason.Length : ChatFinishReason.Stop
            });
        }

        public IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
            ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            throw new NotSupportedException();
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;

        public void Dispose()
        {
        }
    }

    private sealed class Director : IVideoDirector
    {
        public Task<StudioPlan> PlanAsync(VideoBrief brief, CancellationToken ct)
        {
            var scene = new StudioScene("Harbour", 5, new ScreenComposition("ocean", "together",
                [new ScreenBlock("metric", 1, 1, "Time", "Dawn")]), "Good morning.", brief.Prompt!, false);
            return Task.FromResult(new StudioPlan("Boat", "en-GB", [scene, scene with { Title = "Open water", ShowPresenter = true }]));
        }
    }

    private static async Task<WebApplication> CreateApp(string role, Handler? handler = null, IVideoDirector? director = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddSingleton<IVideoDirector>(director ?? new Director());
        builder.Services.AddKeyedSingleton<IVideoDirector>("gemma", new Director());
        builder.Services.AddKeyedSingleton<IVideoDirector>("qwen4", new Director());
        if (handler is not null)
        {
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["TextToVideo:SelfForcing:Endpoint"] = "https://video.example/",
                ["TextToVideo:LongCat:Endpoint"] = "https://longcat.example/",
                ["TextToVideo:MuseTalk:Endpoint"] = "https://musetalk.example/",
                ["TextToVideo:LongCat:ApiKey"] = "longcat-secret",
                ["TextToVideo:MuseTalk:ApiKey"] = "musetalk-secret",
                ["TextToVideo:LTX2:Endpoint"] = "https://ltx.example/",
                ["TextToVideo:LTX2:ApiKey"] = "ltx-secret",
                ["TextToVideo:SelfForcing:ApiKey"] = "server-secret"
            });
            builder.Services.AddHttpClient("TextToVideo").ConfigurePrimaryHttpMessageHandler(() => handler);
        }
        var app = builder.Build();
        app.Use((context, next) =>
        {
            context.Items[typeof(AppUserView)] = new AppUserView(Guid.Empty, "user@example.test", "User",
                [role], true, true, DateTimeOffset.UtcNow, null, "");
            return next(context);
        });
        app.MapVideoPlaygroundEndpoints();

        await app.StartAsync();
        return app;
    }

    private sealed class Handler(Stream? stream = null) : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            if (request.RequestUri!.Host is "longcat.example" or "musetalk.example")
            {
                Assert.Equal(HttpMethod.Post, request.Method);
                Assert.Equal("/v1/videos/presenter", request.RequestUri.AbsolutePath);
                Assert.Equal(request.RequestUri.Host.Split('.')[0] + "-secret", request.Headers.Authorization!.Parameter);
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Accepted)
                {
                    Content = JsonContent.Create(new { status = "queued" })
                });
            }
            if (request.Method == HttpMethod.Post)
            {
                Assert.Equal("https://ltx.example/v1/videos", request.RequestUri!.ToString());
                Assert.Equal(Guid.Empty.ToString("N"), request.Headers.GetValues("X-Video-Owner").Single());
                Assert.Equal("ltx-secret", request.Headers.Authorization!.Parameter);
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { status = "queued" })
                });
            }
            Assert.Equal("server-secret", request.Headers.Authorization!.Parameter);
            Assert.Equal(Guid.Empty.ToString("N"), request.Headers.GetValues("X-Video-Owner").Single());
            Assert.Equal("https://video.example/v1/videos/0123456789abcdef0123456789abcdef/stream", request.RequestUri!.ToString());
            HttpContent content = stream is null
                ? new StringContent("{\"type\":\"frame\",\"data\":\"anBlZw==\"}\n", Encoding.UTF8, "application/x-ndjson")
                : new StreamContent(stream);
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/x-ndjson");
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = content
            });
        }
    }
}
