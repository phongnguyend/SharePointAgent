using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using SharePointAgent.Api;
using SharePointAgent.Domain;
using Xunit;

namespace SharePointAgent.Tests;

public sealed class AiAvatarPlaygroundTests
{
    private const string Root = "/api/admin/ai-avatar-playground";

    [Theory]
    [InlineData(AppRoles.User)]
    [InlineData(AppRoles.GlobalReaderAdmin)]
    [InlineData(AppRoles.GlobalAdmin)]
    public async Task AccessAndRouting(string role)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        var handler = new Inference();
        builder.Services.AddHttpClient("AiAvatarPlayground").ConfigurePrimaryHttpMessageHandler(() => handler);
        builder.Configuration["AIAvatar:Audio2Face3D:Endpoint"] = "https://avatar.example";
        builder.Configuration["AIAvatar:Audio2Face3D:ApiKey"] = new string('a', 32);
        await using var app = builder.Build();
        app.Use((context, next) =>
        {
            context.Items[typeof(AppUserView)] = new AppUserView(Guid.Empty, "user@example.test", "User",
                [role], true, true, DateTimeOffset.UtcNow, null, "");
            return next(context);
        });
        app.MapAiAvatarPlaygroundEndpoints();

        await app.StartAsync();
        using var client = app.GetTestClient();
        using var pcm = new ByteArrayContent([1, 2]);
        pcm.Headers.ContentType = new("application/octet-stream");
        using var response = await client.PostAsync(Root + "/audio2face", pcm);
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
        Assert.True(configured!["audio2face"]);
        Assert.Single(configured);
        Assert.Equal("{}", await response.Content.ReadAsStringAsync());
        using var odd = new ByteArrayContent([1]);
        odd.Headers.ContentType = new("application/octet-stream");
        using var invalid = await client.PostAsync(Root + "/audio2face", odd);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.Equal(1, handler.Calls);
    }

    private sealed class Inference : HttpMessageHandler
    {
        public int Calls { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            Assert.Equal("https://avatar.example/v1/animate", request.RequestUri!.AbsoluteUri);
            Assert.Equal("Bearer", request.Headers.Authorization!.Scheme);
            Assert.Equal(new string('a', 32), request.Headers.Authorization.Parameter);
            Assert.Equal("application/octet-stream", request.Content!.Headers.ContentType!.MediaType);
            Assert.Equal(new byte[] { 1, 2 }, await request.Content!.ReadAsByteArrayAsync(ct));
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{}", System.Text.Encoding.UTF8, "application/json")
            };
        }
    }
}
