using Microsoft.Extensions.Configuration;

namespace SharePointAgent.Infrastructure;

public sealed class AiAvatarEndpoint
{
    private const string Section = "AIAvatar:Audio2Face3D";

    public required Uri Root { get; init; }

    public required string Key { get; init; }

    public static AiAvatarEndpoint? Read(IConfiguration configuration)
    {
        var key = configuration[Section + ":ApiKey"];
        if (key is not { Length: >= 32 } || key.Any(c => c < '!' || c > '~')
            || !Uri.TryCreate(configuration[Section + ":Endpoint"], UriKind.Absolute, out var root)
            || (root.Scheme != "https" && !(root.Scheme == "http" && root.IsLoopback))
            || root.AbsolutePath != "/" || root.UserInfo.Length + root.Query.Length + root.Fragment.Length != 0)
        {
            return null;
        }
        return new AiAvatarEndpoint { Root = root, Key = key };
    }
}
