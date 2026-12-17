using System.ClientModel;
using System.Text.Json;
using Microsoft.Extensions.AI;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

internal static class AzureLlmPlayground
{
    internal static async Task<IResult> StreamAsync(HttpContext http, LlmPlaygroundEndpoints.ChatRequest input,
        DirectorPrompt? storyboard, CancellationToken ct)
    {
        var client = http.RequestServices.GetKeyedService<IChatClient>("llm-playground-azure");
        if (client is null)
        {
            return Results.Conflict(new { error = "Configure Azure OpenAI on the API server." });
        }
        var messages = new List<ChatMessage>();
        if (!string.IsNullOrWhiteSpace(input.Instructions))
        {
            messages.Add(new ChatMessage(ChatRole.System, input.Instructions));
        }
        messages.Add(new ChatMessage(ChatRole.User, input.Prompt!));
        // Reasoning deployments use their default sampling settings.
        var options = storyboard?.CreateOptions(input.MaxTokens) ?? new ChatOptions { MaxOutputTokens = input.MaxTokens };
        http.Response.ContentType = "text/event-stream";
        try
        {
            await foreach (var update in client.GetStreamingResponseAsync(messages, options, ct))
            {
                if (update.FinishReason == ChatFinishReason.ContentFilter)
                {
                    await WriteAsync(new { error = "filtered" });
                    return Results.Empty;
                }
                if (!string.IsNullOrEmpty(update.Text) || update.FinishReason == ChatFinishReason.Length)
                {
                    var choice = new
                    {
                        delta = new { content = update.Text },
                        finish_reason = update.FinishReason == ChatFinishReason.Length ? "length" : null
                    };
                    await WriteAsync(new { choices = new[] { choice } });
                }
                foreach (var usage in update.Contents.OfType<UsageContent>())
                {
                    await WriteAsync(new
                    {
                        usage = new { prompt_tokens = usage.Details.InputTokenCount, completion_tokens = usage.Details.OutputTokenCount }
                    });
                }
            }
            await http.Response.WriteAsync("data: [DONE]\n\n", ct);
        }
        catch (ClientResultException ex)
        {
            if (!http.Response.HasStarted)
            {
                http.Response.ContentType = null;
                var error = ex.Status switch
                {
                    429 => "Azure OpenAI rate limit reached. Retry shortly.",
                    400 => "Azure OpenAI rejected this request. Check the prompt and token limit.",
                    _ => "Azure OpenAI request failed. Check the chat deployment and credentials."
                };
                return Results.Json(new { error }, statusCode: ex.Status is 400 or 429 ? ex.Status : 502);
            }
            await WriteAsync(new { error = "interrupted" });
        }
        return Results.Empty;

        Task WriteAsync(object chunk) =>
            http.Response.WriteAsync($"data: {JsonSerializer.Serialize(chunk)}\n\n", ct);
    }
}
