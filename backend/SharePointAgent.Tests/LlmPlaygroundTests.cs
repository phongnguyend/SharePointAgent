using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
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
        using var response = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "hello", maxTokens = 32, temperature = 0.5 });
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
        Assert.Equal("data: [DONE]\n\n", await response.Content.ReadAsStringAsync());
        using var invalid = await client.PostAsJsonAsync(Root + "/" + model, new { prompt = "", maxTokens = 8000 });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.Equal(1, handler.Calls);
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
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("data: [DONE]\n\n", System.Text.Encoding.UTF8, "text/event-stream")
            };
        }
    }
}
