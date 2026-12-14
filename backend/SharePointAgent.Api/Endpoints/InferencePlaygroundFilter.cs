using SharePointAgent.Domain;

namespace SharePointAgent.Api;

internal sealed class InferencePlaygroundFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        http.Response.Headers.CacheControl = "no-store";
        if (!http.AppUser().Roles.Contains(AppRoles.GlobalAdmin))
        {
            return Results.StatusCode(403);
        }
        try
        {
            return await next(context);
        }
        catch (HttpRequestException) when (!http.Response.HasStarted)
        {
            return Results.Json(new { error = "Could not connect to the model. Check the deployment." }, statusCode: 502);
        }
        catch (OperationCanceledException) when (!http.RequestAborted.IsCancellationRequested && !http.Response.HasStarted)
        {
            return Results.Json(new { error = "Model request timed out. Try a shorter input." }, statusCode: 504);
        }
    }
}
