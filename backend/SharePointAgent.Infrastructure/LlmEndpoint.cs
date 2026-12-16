using Microsoft.Extensions.AI;
using Microsoft.Extensions.Configuration;
using System.ClientModel;

namespace SharePointAgent.Infrastructure;

public sealed class LlmEndpoint
{
    public required Uri Root { get; init; }

    public required string Key { get; init; }

    public static LlmEndpoint? Read(IConfiguration configuration, string model)
    {
        var section = model switch
        {
            "gemma" => "LLM:Gemma",
            "qwen4" => "LLM:Qwen4",
            _ => throw new ArgumentOutOfRangeException(nameof(model))
        };
        var key = configuration[section + ":ApiKey"];
        if (key is not { Length: >= 32 } || key.Any(c => c < '!' || c > '~')
            || !Uri.TryCreate(configuration[section + ":Endpoint"], UriKind.Absolute, out var root)
            || (root.Scheme != "https" && !(root.Scheme == "http" && root.IsLoopback))
            || root.AbsolutePath != "/" || root.UserInfo.Length + root.Query.Length + root.Fragment.Length != 0)
        {
            return null;
        }
        return new LlmEndpoint { Root = root, Key = key };
    }

    public static IVideoDirector CreateDirector(IConfiguration configuration, string model)
    {
        var endpoint = Read(configuration, model) ?? throw new InvalidOperationException($"Configure {model} first.");
        var client = new OpenAI.Chat.ChatClient(model, new ApiKeyCredential(endpoint.Key),
            new OpenAI.OpenAIClientOptions { Endpoint = new Uri(endpoint.Root, "v1"), NetworkTimeout = TimeSpan.FromSeconds(220) });
        return new VideoDirector(client.AsIChatClient());
    }
}
