using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.Options;
using SharePointAgent.Application;
using SharePointAgent.Infrastructure;
using Xunit;

namespace SharePointAgent.Tests;

public sealed class SelfHostedSpeechTests
{
    [Theory]
    [InlineData("kokoro", "af_heart")]
    [InlineData("kittentts", "Bella")]
    public async Task RoutesOnlyKnownVoicesToConfiguredHost(string model, string voice)
    {
        var settings = new TextToSpeechOptions();
        var target = model == "kokoro" ? settings.Kokoro : settings.KittenTTS;
        target.Endpoint = $"https://{model}.example/";
        target.ApiKey = new string('a', 32);
        using var http = new HttpClient(new SpeechHandler(model, voice));
        var service = new SelfHostedSpeechService(http, Options.Create(settings));
        Assert.True(service.Configured(model));
        Assert.False(service.Configured(model == "kokoro" ? "kittentts" : "kokoro"));
        Assert.Throws<ArgumentException>(() => service.Configured("unknown"));
        await Assert.ThrowsAsync<ArgumentException>(() => service.SynthesizeAsync("Hello", $"{model}:unknown", "wav", default));
        var result = await service.SynthesizeAsync("Hello", $"{model}:{voice}", "wav", default);
        Assert.Equal(64, result.Length);
        target.Endpoint = "http://example.test";
        Assert.False(service.Configured(model));
    }

    private sealed class SpeechHandler(string model, string voice) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal($"https://{model}.example/v1/audio/speech", request.RequestUri!.AbsoluteUri);
            Assert.Equal("Bearer", request.Headers.Authorization!.Scheme);
            Assert.Equal(new string('a', 32), request.Headers.Authorization.Parameter);
            var payload = await request.Content!.ReadFromJsonAsync<Dictionary<string, string>>(ct);
            Assert.Equal(voice, payload!["voice"]);
            Assert.Equal("Hello", payload["text"]);
            var data = new byte[64];
            "RIFF"u8.CopyTo(data);
            var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(data) };
            response.Content.Headers.ContentType = new("audio/wav");
            return response;
        }
    }
}
