using Microsoft.AspNetCore.Mvc;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

public static class LlmPlaygroundEndpoints
{
    public sealed record ChatRequest(string? Prompt, string? Instructions, int MaxTokens, double Temperature);

    public static void MapLlmPlaygroundEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/llm-playground");

        group.AddEndpointFilter<InferencePlaygroundFilter>();

        group.MapGet("/options", (IConfiguration config) => Results.Ok(new
        {
            gemma = LlmEndpoint.Read(config, "gemma") != null,
            qwen4 = LlmEndpoint.Read(config, "qwen4") != null
        }));

        group.MapPost("/gemma", (ChatRequest input, HttpContext http, CancellationToken ct) =>
            Chat("gemma", input, http, ct)).WithMetadata(new RequestSizeLimitAttribute(192 * 1024));

        group.MapPost("/qwen4", (ChatRequest input, HttpContext http, CancellationToken ct) =>
            Chat("qwen4", input, http, ct)).WithMetadata(new RequestSizeLimitAttribute(192 * 1024));
    }

    private static async Task<IResult> Chat(string model, ChatRequest input, HttpContext http, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(input.Prompt) || input.Prompt.Length > 16000 || input.Instructions?.Length > 4000
            || input.MaxTokens is < 1 or > 4096 || input.Temperature is < 0 or > 2)
        {
            return Results.BadRequest(new { error = "Check the prompt, instructions, temperature and token limit." });
        }
        var messages = new List<object>();
        if (!string.IsNullOrWhiteSpace(input.Instructions))
        {
            messages.Add(new { role = "system", content = input.Instructions });
        }
        messages.Add(new { role = "user", content = input.Prompt });
        using var body = JsonContent.Create(new
        {
            model,
            messages,
            stream = true,
            stream_options = new { include_usage = true },
            max_tokens = input.MaxTokens,
            temperature = input.Temperature
        });
        return await LlmPlaygroundProxy.Forward(http, model, body, ct);
    }
}
