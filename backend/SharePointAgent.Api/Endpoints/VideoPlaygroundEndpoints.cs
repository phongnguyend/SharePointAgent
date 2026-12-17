using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SharePointAgent.Domain;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

public static class VideoPlaygroundEndpoints
{
    private static readonly Dictionary<string, (string Section, string Name)> Models = new()
    {
        ["wan21"] = ("Wan21", "Wan 2.1 · MP4"),
        ["self-forcing"] = ("SelfForcing", "Self Forcing · Live stream"),
        ["longcat"] = ("LongCat", "LongCat Avatar 1.6"),
        ["musetalk"] = ("MuseTalk", "MuseTalk 1.5"),
        ["ltx2"] = ("LTX2", "LTX-2 · MP4 with audio")
    };

    public static void MapVideoPlaygroundEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/video-playground");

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
            catch (HttpRequestException) when (!context.HttpContext.Response.HasStarted)
            {
                return Results.Json(new { error = "Video service unavailable. Check its deployment and credentials." }, statusCode: 502);
            }
            catch (OperationCanceledException) when (!context.HttpContext.RequestAborted.IsCancellationRequested && !context.HttpContext.Response.HasStarted)
            {
                return Results.Json(new { error = "Video service timed out." }, statusCode: 504);
            }
        });

        group.MapGet("/options", (IConfiguration configuration) => Results.Ok(new
        {
            models = Models.Keys.Select(model => new
            {
                id = model,
                name = Models[model].Name,
                audio = model is "ltx2" or "longcat" or "musetalk",
                streaming = model == "self-forcing",
                configured = GetEndpoint(configuration, model) is not null
            })
        }));

        group.MapGet("/studio/prompt", (string engine) =>
        {
            if (engine is not ("screens" or "wan21" or "self-forcing" or "ltx2"))
            {
                return Results.BadRequest(new { error = "Select a Studio engine." });
            }
            return Results.Ok(VideoDirector.BuildPrompt(engine));
        });

        group.MapPost("/studio/plan", async (VideoBrief brief, HttpContext context, CancellationToken ct) =>
        {
            if (brief.Prompt is { Length: > 32000 })
            {
                return Results.BadRequest(new { error = "The video brief exceeds 32,000 characters. Split it into smaller parts." });
            }
            if (string.IsNullOrWhiteSpace(brief.Prompt) || brief.Director is not (null or "azure" or "gemma" or "qwen4") ||
                brief.Engine is not ("screens" or "wan21" or "self-forcing" or "ltx2"))
            {
                return Results.BadRequest(new { error = "Enter a brief of up to 32,000 characters and select a Studio engine." });
            }
            try
            {
                var director = brief.Director is "gemma" or "qwen4"
                    ? context.RequestServices.GetRequiredKeyedService<IVideoDirector>(brief.Director)
                    : context.RequestServices.GetRequiredService<IVideoDirector>();
                return Results.Ok(await director.PlanAsync(brief, ct));
            }
            catch (StoryboardException error)
            {
                return Results.Json(new { error = error.Message }, statusCode: 502);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return Results.Json(new { error = "The director timed out while planning scenes. Retry or select another director." }, statusCode: 504);
            }
            catch (Exception error) when (error is InvalidOperationException or JsonException or System.ClientModel.ClientResultException
                or Azure.Identity.AuthenticationFailedException or HttpRequestException)
            {
                var name = brief.Director switch
                {
                    "gemma" => "Gemma",
                    "qwen4" => "Qwen4",
                    _ => "Azure OpenAI"
                };
                var status = (error as System.ClientModel.ClientResultException)?.Status;
                var reason = error switch
                {
                    Azure.Identity.AuthenticationFailedException or System.ClientModel.ClientResultException { Status: 401 or 403 }
                        => "authentication failed. Check the configured credentials and access.",
                    System.ClientModel.ClientResultException { Status: 404 }
                        => "could not find the configured deployment. Check the endpoint and model name.",
                    System.ClientModel.ClientResultException { Status: 429 }
                        => "is rate limited. Wait before retrying or check the available quota.",
                    System.ClientModel.ClientResultException { Status: 400 }
                        => "rejected the planning request. Check model limits and JSON output support.",
                    JsonException => "returned an invalid JSON response.",
                    InvalidOperationException => "could not start planning. Check the director configuration.",
                    _ => "is unavailable. Check the endpoint or try again later."
                };
                var logger = context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("VideoStudio");
                logger.LogWarning("Storyboard request failed for {Director} with {ErrorType} and status {Status}",
                    name, error.GetType().Name, status);
                return Results.Json(new { error = $"{name} {reason}" }, statusCode: 502);
            }
        }).WithMetadata(new RequestSizeLimitAttribute(256 * 1024));

        group.MapPost("/longcat/jobs/presenter", (JsonElement input, HttpContext context, CancellationToken ct) =>
            Forward(context, "longcat", "v1/videos/presenter", HttpMethod.Post, input, ct))
            .WithMetadata(new RequestSizeLimitAttribute(2 * 1024 * 1024));

        group.MapPost("/musetalk/jobs/presenter", (JsonElement input, HttpContext context, CancellationToken ct) =>
            Forward(context, "musetalk", "v1/videos/presenter", HttpMethod.Post, input, ct))
            .WithMetadata(new RequestSizeLimitAttribute(2 * 1024 * 1024));

        group.MapPost("/{model}/jobs", (string model, JsonElement input, HttpContext context, CancellationToken ct) =>
            Forward(context, model, "v1/videos", HttpMethod.Post, input, ct))
            .WithMetadata(new RequestSizeLimitAttribute(16 * 1024));

        group.MapGet("/{model}/jobs/{id:guid}", (string model, Guid id, HttpContext context, CancellationToken ct) =>
            Forward(context, model, $"v1/videos/{id:N}", HttpMethod.Get, null, ct));

        group.MapDelete("/{model}/jobs/{id:guid}", (string model, Guid id, HttpContext context, CancellationToken ct) =>
            Forward(context, model, $"v1/videos/{id:N}", HttpMethod.Delete, null, ct));

        group.MapGet("/{model}/jobs/{id:guid}/content", (string model, Guid id, HttpContext context, CancellationToken ct) =>
            Forward(context, model, $"v1/videos/{id:N}/content", HttpMethod.Get, null, ct));

        group.MapGet("/{model}/jobs/{id:guid}/stream", (string model, Guid id, HttpContext context, CancellationToken ct) =>
            Forward(context, model, $"v1/videos/{id:N}/stream", HttpMethod.Get, null, ct));
    }

    private static Uri? GetEndpoint(IConfiguration configuration, string model)
    {
        var section = Models[model].Section;
        if (string.IsNullOrWhiteSpace(configuration[$"TextToVideo:{section}:ApiKey"]))
        {
            return null;
        }
        return Uri.TryCreate(configuration[$"TextToVideo:{section}:Endpoint"]?.TrimEnd('/') + "/", UriKind.Absolute, out var uri)
            && (uri.Scheme == "https" || (uri.Scheme == "http" && uri.IsLoopback)) ? uri : null;
    }

    private static async Task<IResult> Forward(HttpContext context, string model, string path, HttpMethod method,
        JsonElement? input, CancellationToken ct)
    {
        if (!Models.ContainsKey(model))
        {
            return Results.NotFound();
        }
        var configuration = context.RequestServices.GetRequiredService<IConfiguration>();
        var endpoint = GetEndpoint(configuration, model);
        if (endpoint is null)
        {
            return Results.Conflict(new { error = "Configure this TextToVideo model's endpoint and API key on the server." });
        }
        var section = Models[model].Section;
        using var request = new HttpRequestMessage(method, new Uri(endpoint, path));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", configuration[$"TextToVideo:{section}:ApiKey"]);
        request.Headers.Add("X-Video-Owner", context.AppUser().Id.ToString("N"));
        if (input is not null)
        {
            request.Content = JsonContent.Create(input.Value);
        }
        var client = context.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient("TextToVideo");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(15));
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (!response.IsSuccessStatusCode)
        {
            var status = (int)response.StatusCode;
            var message = status switch
            {
                404 => "Video job not found or expired.",
                409 => "Video is not ready.",
                422 => "Invalid generation settings. Check prompt length, frames, steps, and seed.",
                429 => "Video service is full. Delete completed jobs or try later.",
                _ => "Video service failed. Check its deployment and credentials."
            };
            return Results.Json(new { error = message }, statusCode: status is 404 or 409 or 422 or 429 ? status : 502);
        }
        context.Response.StatusCode = (int)response.StatusCode;
        context.Response.ContentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
        context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpResponseBodyFeature>()?.DisableBuffering();
        await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
        await stream.CopyToAsync(context.Response.Body, timeout.Token);
        return Results.Empty;
    }
}
