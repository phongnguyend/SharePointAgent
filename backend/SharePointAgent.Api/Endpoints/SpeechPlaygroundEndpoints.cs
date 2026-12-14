using Azure.Identity;
using Microsoft.AspNetCore.Mvc;
using SharePointAgent.Domain;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

public static class SpeechPlaygroundEndpoints
{
    public static void MapSpeechPlaygroundEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/speech-playground");

        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            if (!context.HttpContext.AppUser().Roles.Contains(AppRoles.GlobalAdmin))
            {
                return Results.StatusCode(403);
            }
            try
            {
                return await next(context);
            }
            catch (ArgumentException exception)
            {
                return Results.BadRequest(new { error = exception.Message });
            }
            catch (InvalidOperationException)
            {
                return Results.Conflict(new { error = "Configure Speech endpoint and credentials on the server." });
            }
            catch (AuthenticationFailedException)
            {
                return Results.Conflict(new { error = "Azure Speech authentication failed. Check the server's Azure credentials." });
            }
            catch (SpeechServiceException exception)
            {
                return Results.Json(new { error = exception.Message }, statusCode: 502);
            }
            catch (HttpRequestException)
            {
                return Results.Json(new { error = "Could not reach the speech service. Check the endpoint and network access." }, statusCode: 502);
            }
            catch (OperationCanceledException) when (!context.HttpContext.RequestAborted.IsCancellationRequested)
            {
                return Results.Json(new { error = "Speech synthesis timed out. Try a shorter text." }, statusCode: 504);
            }
        });

        group.MapGet("/options", async (HttpContext context, string? model, CancellationToken ct) =>
        {
            if (model is not (null or "azure"))
            {
                var hosted = context.RequestServices.GetRequiredService<SelfHostedSpeechService>();
                var configured = hosted.Configured(model);
                return Results.Ok(new { configured, maxCharacters = SpeechPlaygroundService.MaxCharacters,
                    voices = configured ? SelfHostedSpeechService.Voices(model) : [] });
            }
            var service = context.RequestServices.GetRequiredService<SpeechPlaygroundService>();
            return Results.Ok(new { configured = service.Configured, maxCharacters = SpeechPlaygroundService.MaxCharacters,
                voices = service.Configured ? await service.GetVoicesAsync(ct) : [] });
        });

        group.MapPost("", async (HttpContext context, SynthesisRequest request, CancellationToken ct) =>
        {
            var audio = request.Voice?.Contains(':') == true
                ? await context.RequestServices.GetRequiredService<SelfHostedSpeechService>()
                    .SynthesizeAsync(request.Text, request.Voice, request.Format, ct)
                : await context.RequestServices.GetRequiredService<SpeechPlaygroundService>()
                    .SynthesizeAsync(request.Text, request.Voice, request.Format, ct);
            return Results.File(audio, request.Format == "wav" ? "audio/wav" : "audio/mpeg", $"speech.{request.Format}");
        }).WithMetadata(new RequestSizeLimitAttribute(64 * 1024));
    }

    public sealed record SynthesisRequest(string? Text, string? Voice, string? Format);
}
