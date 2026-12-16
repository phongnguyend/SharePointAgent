using System.Net.Http.Headers;
using SharePointAgent.Infrastructure;

namespace SharePointAgent.Api;

internal static class LlmPlaygroundProxy
{
    private const string ResponseType = "text/event-stream";

    internal static async Task<IResult> Forward(HttpContext http, string model, HttpContent body, CancellationToken ct)
    {
        var endpoint = LlmEndpoint.Read(http.RequestServices.GetRequiredService<IConfiguration>(), model);
        if (endpoint is null)
        {
            return Results.Conflict(new { error = $"Configure the {model} endpoint and key on the API server." });
        }
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(endpoint.Root, "v1/chat/completions")) { Content = body };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", endpoint.Key);
        using var client = http.RequestServices.GetRequiredService<IHttpClientFactory>().CreateClient("LlmPlayground");
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(220));
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, limit.Token);
        if (!response.IsSuccessStatusCode || response.Content.Headers.ContentType?.MediaType != ResponseType)
        {
            var status = (int)response.StatusCode;
            var error = status switch
            {
                429 => "Model is busy. Retry shortly.",
                400 or 413 => "The model rejected this input. Try a shorter request.",
                _ => "Model request failed. Check the deployment and credentials."
            };
            return Results.Json(new { error }, statusCode: status is 400 or 413 or 429 ? status : 502);
        }
        http.Response.ContentType = ResponseType;
        await response.Content.CopyToAsync(http.Response.Body, limit.Token);
        return Results.Empty;
    }
}
