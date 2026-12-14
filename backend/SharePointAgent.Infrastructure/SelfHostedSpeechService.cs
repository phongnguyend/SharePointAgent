using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Microsoft.Extensions.Options;
using SharePointAgent.Application;

namespace SharePointAgent.Infrastructure;

public sealed class SelfHostedSpeechService(HttpClient http, IOptions<TextToSpeechOptions> options)
{
    private TextToSpeechOptions.ModelOptions Settings(string model) => model switch
    {
        "kokoro" => options.Value.Kokoro,
        "kittentts" => options.Value.KittenTTS,
        _ => throw new ArgumentException("Unknown speech model.")
    };

    public bool Configured(string model)
    {
        var settings = Settings(model);
        return Uri.TryCreate(settings.Endpoint, UriKind.Absolute, out var uri)
            && (uri.Scheme == "https" || (uri.Scheme == "http" && uri.IsLoopback))
            && uri.AbsolutePath == "/" && uri.Query.Length == 0 && uri.Fragment.Length == 0 && uri.UserInfo.Length == 0
            && settings.ApiKey.Length >= 32 && settings.ApiKey.All(c => c is >= '!' and <= '~');
    }

    public static SpeechVoice[] Voices(string model) => model switch
    {
        "kokoro" => [
            new("kokoro:af_heart", "Heart", "en-US", "Female"),
            new("kokoro:am_michael", "Michael", "en-US", "Male"),
            new("kokoro:bf_emma", "Emma", "en-GB", "Female"),
            new("kokoro:bm_george", "George", "en-GB", "Male")
        ],
        "kittentts" => [
            new("kittentts:Bella", "Bella", "en-US", "Female"),
            new("kittentts:Jasper", "Jasper", "en-US", "Male"),
            new("kittentts:Luna", "Luna", "en-US", "Female"),
            new("kittentts:Bruno", "Bruno", "en-US", "Male"),
            new("kittentts:Rosie", "Rosie", "en-US", "Female"),
            new("kittentts:Hugo", "Hugo", "en-US", "Male"),
            new("kittentts:Kiki", "Kiki", "en-US", "Female"),
            new("kittentts:Leo", "Leo", "en-US", "Male")
        ],
        _ => throw new ArgumentException("Unknown speech model.")
    };

    public async Task<byte[]> SynthesizeAsync(string? text, string voice, string? format, CancellationToken ct)
    {
        var model = voice.Split(':')[0];
        if (string.IsNullOrWhiteSpace(text) || text.Length > SpeechPlaygroundService.MaxCharacters
            || format is not ("wav" or "mp3") || !Voices(model).Any(item => item.ShortName == voice))
        {
            throw new ArgumentException("Check text length, speech model, voice and output format.");
        }
        if (!Configured(model))
        {
            throw new InvalidOperationException();
        }
        var settings = Settings(model);
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(new Uri(settings.Endpoint), "/v1/audio/speech"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.ApiKey);
        request.Content = JsonContent.Create(new { text, voice = voice[(model.Length + 1)..], format });
        using var response = await http.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode)
        {
            var advice = response.StatusCode switch
            {
                HttpStatusCode.Unauthorized => "Check the model API key.",
                HttpStatusCode.TooManyRequests => "The model is busy. Retry shortly.",
                _ => "Check the model deployment and input text."
            };
            throw new SpeechServiceException(response.StatusCode, $"{model} synthesis failed (HTTP {(int)response.StatusCode}). {advice}");
        }
        var bytes = await response.Content.ReadAsByteArrayAsync(ct);
        if (response.Content.Headers.ContentType?.MediaType != (format == "wav" ? "audio/wav" : "audio/mpeg")
            || bytes.Length < 44 || (format == "wav" && !bytes.AsSpan().StartsWith("RIFF"u8)))
        {
            throw new SpeechServiceException(HttpStatusCode.BadGateway, "The speech model returned invalid audio.");
        }
        return bytes;
    }
}
