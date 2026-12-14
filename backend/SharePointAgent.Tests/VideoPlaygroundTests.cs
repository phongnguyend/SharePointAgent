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
        foreach (var route in new[] { "/api/admin/video-playground/options", path, path + "/content", path + "/stream" })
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
        var plan = await response.Content.ReadFromJsonAsync<StudioPlan>();
        Assert.True(VideoDirector.Valid(plan));
        Assert.Equal("Harbour", plan!.Scenes[0].Title);
        Assert.False(VideoDirector.Valid(plan with { Scenes = [plan.Scenes[0]] }));
        Assert.False(VideoDirector.Valid(plan with { Scenes = [plan.Scenes[0], plan.Scenes[1] with { Seconds = 0 }] }));
        Assert.True(response.Headers.CacheControl!.NoStore);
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
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new VideoDirector(new PlanningChat(json, true)).PlanAsync(brief, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new VideoDirector(new PlanningChat("invalid")).PlanAsync(brief, default));
    }

    private sealed class PlanningChat(string json, bool truncated = false) : IChatClient
    {
        public string Instructions { get; private set; } = "";

        public string UserMessage { get; private set; } = "";

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default)
        {
            var input = messages.ToArray();
            Instructions = input.First().Text;
            UserMessage = input.Last().Text;
            return Task.FromResult(new ChatResponse(new ChatMessage(ChatRole.Assistant, json))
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
            var scene = new StudioScene("Harbour", 5, "hero", [new ScreenItem("Time", "Dawn")], "Good morning.", brief.Prompt!, false);
            return Task.FromResult(new StudioPlan("Boat", "en-GB", [scene, scene with { Title = "Open water", ShowPresenter = true }]));
        }
    }

    private static async Task<WebApplication> CreateApp(string role, Handler? handler = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddSingleton<IVideoDirector>(new Director());
        builder.Services.AddKeyedSingleton<IVideoDirector>("gemma", new Director());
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
