using Microsoft.Extensions.AI;
using Microsoft.Extensions.Configuration;
using System.ClientModel;

namespace SharePointAgent.Infrastructure;

public sealed class LlmEndpoint
{
    private const string Section = "LLM:Gemma";

    public required Uri Root { get; init; }

    public required string Key { get; init; }

    public static LlmEndpoint? Read(IConfiguration configuration)
    {
        var key = configuration[Section + ":ApiKey"];
        if (key is not { Length: >= 32 } || key.Any(c => c < '!' || c > '~')
            || !Uri.TryCreate(configuration[Section + ":Endpoint"], UriKind.Absolute, out var root)
            || (root.Scheme != "https" && !(root.Scheme == "http" && root.IsLoopback))
            || root.AbsolutePath != "/" || root.UserInfo.Length + root.Query.Length + root.Fragment.Length != 0)
        {
            return null;
        }
        return new LlmEndpoint { Root = root, Key = key };
    }

    public static IVideoDirector CreateGemmaDirector(IConfiguration configuration)
    {
        var endpoint = Read(configuration) ?? throw new InvalidOperationException("Configure Gemma first.");
        var client = new OpenAI.Chat.ChatClient("gemma", new ApiKeyCredential(endpoint.Key),
            new OpenAI.OpenAIClientOptions { Endpoint = new Uri(endpoint.Root, "v1"), NetworkTimeout = TimeSpan.FromSeconds(220) });
        return new VideoDirector(client.AsIChatClient());
    }
}
