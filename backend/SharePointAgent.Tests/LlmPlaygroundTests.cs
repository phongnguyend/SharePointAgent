using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.DependencyInjection;
using SharePointAgent.Api;
using SharePointAgent.Domain;
using SharePointAgent.Infrastructure;
using Xunit;

namespace SharePointAgent.Tests;

public sealed class LlmPlaygroundTests
{
    private const string Root = "/api/admin/llm-playground";

    [Theory]
    [InlineData(AppRoles.User, "azure")]
    [InlineData(AppRoles.GlobalReaderAdmin, "azure")]
    [InlineData(AppRoles.GlobalAdmin, "azure")]
    [InlineData(AppRoles.User, "gemma")]
    [InlineData(AppRoles.User, "qwen4")]
    [InlineData(AppRoles.GlobalReaderAdmin, "gemma")]
    [InlineData(AppRoles.GlobalReaderAdmin, "qwen4")]
    [InlineData(AppRoles.GlobalAdmin, "gemma")]
    [InlineData(AppRoles.GlobalAdmin, "qwen4")]
    public async Task AccessAndRouting(string role, string model)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        var handler = new Inference(model);
        builder.Services.AddKeyedSingleton<IChatClient>("llm-playground-azure", new AzureChat());
        builder.Services.AddHttpClient("LlmPlayground").ConfigurePrimaryHttpMessageHandler(() => handler);
        builder.Configuration["LLM:Gemma:Endpoint"] = "https://gemma.example/";
        builder.Configuration["LLM:Gemma:ApiKey"] = new string('g', 32);
        builder.Configuration["LLM:Qwen4:Endpoint"] = "https://qwen4.example";
        builder.Configuration["LLM:Qwen4:ApiKey"] = new string('q', 32);
        await using var app = builder.Build();
        app.Use((context, next) =>
        {
            context.Items[typeof(AppUserView)] = new AppUserView(Guid.Empty, "user@example.test", "User",
                [role], true, true, DateTimeOffset.UtcNow, null, "");
            return next(context);
        });
        app.MapLlmPlaygroundEndpoints();

        await app.StartAsync();
        using var client = app.GetTestClient();
        using var response = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "hello", instructions = "brief", maxTokens = 32, temperature = 0.5 });
        using var options = await client.GetAsync(Root + "/options");
        if (role != AppRoles.GlobalAdmin)
        {
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, options.StatusCode);
            Assert.Equal(0, handler.Calls);
            return;
        }
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.True(options.Headers.CacheControl!.NoStore);
        var configured = await options.Content.ReadFromJsonAsync<Dictionary<string, bool>>();
        Assert.True(configured!["gemma"]);
        Assert.True(configured["qwen4"]);
        Assert.True(configured["azure"]);
        using var invalidEngine = await client.PostAsJsonAsync(Root + "/" + model,
            new { prompt = "hello", maxTokens = 16_000, storyboardEngine = "unknown" });
        Assert.Equal(HttpStatusCode.BadRequest, invalidEngine.StatusCode);
        using var storyboard = await client.PostAsJsonAsync(Root + "/" + model,
            new { prompt = "hello", instructions = "brief", maxTokens = 16_000, storyboardEngine = "self-forcing" });
        Assert.Equal(HttpStatusCode.OK, storyboard.StatusCode);
        if (model == "azure")
        {
            var stream = await response.Content.ReadAsStringAsync();
            Assert.Contains("\"content\":\"Hi\"", stream);
            Assert.Contains("\"prompt_tokens\":12,\"completion_tokens\":2", stream);
            Assert.EndsWith("data: [DONE]\n\n", stream);
            using var tooMany = await client.PostAsJsonAsync(Root + "/azure", new { prompt = "hello", maxTokens = 128_001 });
            Assert.Equal(HttpStatusCode.BadRequest, tooMany.StatusCode);
            Assert.Equal(0, handler.Calls);
            return;
        }
        Assert.Equal("data: [DONE]\n\n", await response.Content.ReadAsStringAsync());
        using var invalid = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "", maxTokens = 8000 });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        var large = new { prompt = new string('a', 96_000), instructions = new string('b', 32_000), maxTokens = 32 };
        using var accepted = await client.PostAsJsonAsync(Root + "/" + model, large);
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
        using var longPrompt = await client.PostAsJsonAsync(Root + "/" + model, large with { prompt = large.prompt + "x" });
        Assert.Equal(HttpStatusCode.BadRequest, longPrompt.StatusCode);
        using var longInstructions = await client.PostAsJsonAsync(Root + "/" + model, large with { instructions = large.instructions + "x" });
        Assert.Equal(HttpStatusCode.BadRequest, longInstructions.StatusCode);
        var limit = model == "gemma" ? 49_152 : 65_536;
        using var maximum = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "hello", maxTokens = limit });
        Assert.Equal(HttpStatusCode.OK, maximum.StatusCode);
        using var excessive = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "hello", maxTokens = limit + 1 });
        Assert.Equal(HttpStatusCode.BadRequest, excessive.StatusCode);
        Assert.Equal(4, handler.Calls);
    }

    [Fact]
    public void Qwen4RequiresItsOwnEndpointAndKey()
    {
        var configuration = WebApplication.CreateBuilder().Configuration;
        configuration["LLM:Gemma:Endpoint"] = "https://gemma.example/";
        configuration["LLM:Gemma:ApiKey"] = new string('g', 32);
        configuration["LLM:Qwen4:Endpoint"] = "https://qwen4.example/";
        configuration["LLM:Qwen4:ApiKey"] = "";
        Assert.NotNull(LlmEndpoint.Read(configuration, "gemma"));
        Assert.Null(LlmEndpoint.Read(configuration, "qwen4"));

        configuration["LLM:Qwen4:ApiKey"] = new string('q', 32);
        configuration["LLM:Qwen4:Endpoint"] = "http://qwen4.example/";
        Assert.Null(LlmEndpoint.Read(configuration, "qwen4"));
    }

    private sealed class AzureChat : IChatClient
    {
        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
            ChatOptions? options = null, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            Assert.Equal(new[] { "brief", "hello" }, messages.Select(message => message.Text));
            if (options!.MaxOutputTokens == 16_000)
            {
                var format = Assert.IsType<ChatResponseFormatJson>(options.ResponseFormat);
                Assert.True(JsonElement.DeepEquals(VideoDirector.BuildPrompt("self-forcing").Schema, format.Schema!.Value));
                Assert.Equal(true, options.AdditionalProperties!["strict"]);
            }
            else
            {
                Assert.Equal(32, options.MaxOutputTokens);
                Assert.Null(options.ResponseFormat);
            }
            Assert.Null(options.Temperature);
            await Task.Yield();
            yield return new ChatResponseUpdate(ChatRole.Assistant, "Hi");
            yield return new ChatResponseUpdate(ChatRole.Assistant,
                [new UsageContent(new UsageDetails { InputTokenCount = 12, OutputTokenCount = 2 })]);
        }

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public object? GetService(Type serviceType, object? serviceKey = null) => null;

        public void Dispose()
        {
        }
    }

    private sealed class Inference(string model) : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            Assert.Equal($"https://{model}.example/v1/chat/completions", request.RequestUri!.AbsoluteUri);
            Assert.Equal("Bearer", request.Headers.Authorization!.Scheme);
            Assert.Equal(new string(model[0], 32), request.Headers.Authorization.Parameter);
            Assert.Contains($"\"model\":\"{model}\"", await request.Content!.ReadAsStringAsync(ct));
            Assert.Contains("\"stream\":true", await request.Content!.ReadAsStringAsync(ct));
            Assert.Contains("\"stream_options\":{\"include_usage\":true}", await request.Content.ReadAsStringAsync(ct));
            var payload = await request.Content.ReadFromJsonAsync<JsonElement>(ct);
            if (payload.GetProperty("max_tokens").GetInt32() == 16_000)
            {
                var format = payload.GetProperty("response_format");
                Assert.Equal("json_schema", format.GetProperty("type").GetString());
                var schema = format.GetProperty("json_schema");
                Assert.True(schema.GetProperty("strict").GetBoolean());
                Assert.True(JsonElement.DeepEquals(VideoDirector.BuildPrompt("self-forcing").Schema, schema.GetProperty("schema")));
                Assert.False(payload.TryGetProperty("temperature", out _));
            }
            else
            {
                Assert.False(payload.TryGetProperty("response_format", out _));
            }
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("data: [DONE]\n\n", System.Text.Encoding.UTF8, "text/event-stream")
            };
        }
    }
}
