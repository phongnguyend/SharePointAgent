using System.Net.Http.Headers;
using Microsoft.AspNetCore.Mvc;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

public static class AiAvatarPlaygroundEndpoints
{
    private const int MaxAudio = 60 * 16000 * 2;

    public static void MapAiAvatarPlaygroundEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/ai-avatar-playground");

        group.AddEndpointFilter<InferencePlaygroundFilter>();

        group.MapGet("/options", (IConfiguration config) => Results.Ok(new
        {
            audio2face = AiAvatarEndpoint.Read(config) != null
        }));

        group.MapPost("/audio2face", (HttpContext http, CancellationToken ct) =>
            Animate(http, ct)).WithMetadata(new RequestSizeLimitAttribute(MaxAudio));
    }

    private static async Task<IResult> Animate(HttpContext http, CancellationToken ct)
    {
        var length = http.Request.ContentLength;
        if (http.Request.ContentType != "application/octet-stream" || length is null or <= 0 or > MaxAudio || length % 2 != 0)
        {
            return Results.BadRequest(new { error = "Send up to 60 seconds of mono 16 kHz PCM audio." });
        }
        var bytes = new byte[(int)length.Value];
        await http.Request.Body.ReadExactlyAsync(bytes, ct);
        using var body = new ByteArrayContent(bytes);
        body.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        return await AiAvatarPlaygroundProxy.Forward(http, body, ct);
    }
}
