using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.AI;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

public static class LlmPlaygroundEndpoints
{
    private const int MaxInstructions = 32_000;
    private const int MaxMessage = 96_000;
    // Allow six bytes per escaped UTF-16 code unit plus the JSON envelope.
    private const int MaxRequestBytes = 6 * (MaxInstructions + MaxMessage) + 4096;

    public sealed record ChatRequest(string? Prompt, string? Instructions, int MaxTokens, double? Temperature,
        string? StoryboardEngine = null);

    public static void MapLlmPlaygroundEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/admin/llm-playground");

        group.AddEndpointFilter<InferencePlaygroundFilter>();

        group.MapGet("/options", (IConfiguration config, IServiceProviderIsKeyedService services) => Results.Ok(new
        {
            azure = services.IsKeyedService(typeof(IChatClient), "llm-playground-azure"),
            gemma = LlmEndpoint.Read(config, "gemma") != null,
            qwen4 = LlmEndpoint.Read(config, "qwen4") != null
        }));

        group.MapPost("/azure", (ChatRequest input, HttpContext http, CancellationToken ct) =>
            Chat("azure", input, http, ct)).WithMetadata(new RequestSizeLimitAttribute(MaxRequestBytes));

        group.MapPost("/gemma", (ChatRequest input, HttpContext http, CancellationToken ct) =>
            Chat("gemma", input, http, ct)).WithMetadata(new RequestSizeLimitAttribute(MaxRequestBytes));

        group.MapPost("/qwen4", (ChatRequest input, HttpContext http, CancellationToken ct) =>
            Chat("qwen4", input, http, ct)).WithMetadata(new RequestSizeLimitAttribute(MaxRequestBytes));
    }

    private static async Task<IResult> Chat(string model, ChatRequest input, HttpContext http, CancellationToken ct)
    {
        // Match --ctx-size in each LLM start.sh. llama.cpp tokenizes the formatted prompt.
        var maxOutput = model switch
        {
            "azure" => 128_000,
            "gemma" => 49_152,
            _ => 65_536
        };
        if (input.MaxTokens < 1 || input.MaxTokens > maxOutput)
        {
            return Results.BadRequest(new { error = $"Max tokens must be between 1 and {maxOutput}." });
        }
        if (string.IsNullOrWhiteSpace(input.Prompt) || input.Prompt.Length > MaxMessage || input.Instructions?.Length > MaxInstructions
            || input.Temperature is < 0 or > 2)
        {
            return Results.BadRequest(new { error = "Check the prompt, instructions, temperature and token limit." });
        }
        if (input.StoryboardEngine is not (null or "screens" or "wan21" or "self-forcing" or "ltx2"))
        {
            return Results.BadRequest(new { error = "Select a supported storyboard engine." });
        }
        // Resolve the same trusted schema as Studio, without accepting arbitrary client schemas.
        var storyboard = input.StoryboardEngine is { } engine ? VideoDirector.BuildPrompt(engine) : null;
        if (model == "azure")
        {
            return await AzureLlmPlayground.StreamAsync(http, input, storyboard, ct);
        }
        var messages = new List<object>();
        if (!string.IsNullOrWhiteSpace(input.Instructions))
        {
            messages.Add(new { role = "system", content = input.Instructions });
        }
        messages.Add(new { role = "user", content = input.Prompt });
        var payload = new Dictionary<string, object>
        {
            ["model"] = model,
            ["messages"] = messages,
            ["stream"] = true,
            ["stream_options"] = new { include_usage = true },
            ["max_tokens"] = input.MaxTokens
        };
        if (input.Temperature is { } temperature)
        {
            payload["temperature"] = temperature;
        }
        if (storyboard is not null)
        {
            payload["response_format"] = new
            {
                type = "json_schema",
                json_schema = new { name = nameof(StudioPlan), strict = true, schema = storyboard.Schema }
            };
        }
        using var body = JsonContent.Create(payload);
        return await LlmPlaygroundProxy.Forward(http, model, body, ct);
    }
}
