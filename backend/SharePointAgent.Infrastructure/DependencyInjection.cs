using Azure;
using Azure.AI.OpenAI;
using Azure.Core;
using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Azure.Search.Documents;
using Azure.Search.Documents.Indexes;
using Azure.Storage.Blobs;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.Graph;
using SharePointAgent.Persistence;
using SharePointAgent.Application;
using SharePointAgent.Domain;
using SharePointAgent.Infrastructure.KnowledgeGraph;

using SearchOptions = SharePointAgent.Application.SearchOptions;

namespace SharePointAgent.Infrastructure;

public static class DependencyInjection
{
    public static IServiceCollection AddWinnowNativeClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<WinnowNativeOptions>().Bind(configuration.GetSection(WinnowNativeOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(options => string.IsNullOrWhiteSpace(options.Endpoint) ||
                (Uri.TryCreate(options.Endpoint, UriKind.Absolute, out var uri) &&
                 uri.Scheme is "http" or "https" && uri.UserInfo.Length == 0 &&
                 uri.Query.Length == 0 && uri.Fragment.Length == 0),
                "WinnowNative:Endpoint must be an HTTP(S) server base URL without credentials, query or fragment.");
        services.AddHttpClient<WinnowNativeClient>(client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        return services;
    }

    public static IServiceCollection AddLayaNativeClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<LayaNativeOptions>().Bind(configuration.GetSection(LayaNativeOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(options => string.IsNullOrWhiteSpace(options.Endpoint) ||
                (Uri.TryCreate(options.Endpoint, UriKind.Absolute, out var uri) &&
                 uri.Scheme is "http" or "https" && uri.UserInfo.Length == 0 &&
                 uri.Query.Length == 0 && uri.Fragment.Length == 0),
                "LayaNative:Endpoint must be an HTTP(S) server base URL without credentials, query or fragment.");
        services.AddHttpClient<LayaNativeClient>(client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        return services;
    }

    public static IServiceCollection AddMicrosoftDecisionClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<MicrosoftDecisionOptions>().Bind(configuration.GetSection(MicrosoftDecisionOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => !o.IsConfigured || (Uri.TryCreate(o.Endpoint, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
                uri.UserInfo.Length == 0 && uri.Fragment.Length == 0 && uri.AbsolutePath != "/"),
                "MicrosoftDecision:Endpoint must be the full HTTPS decision API URL, without credentials or fragment.");
        services.AddHttpClient<MicrosoftDecisionClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<MicrosoftDecisionOptions>>().Value.TimeoutSeconds))
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        return services;
    }

    public static IServiceCollection AddJevClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<JevOptions>().Bind(configuration.GetSection(JevOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => Uri.TryCreate(o.Endpoint, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
                uri.UserInfo.Length == 0 && uri.Fragment.Length == 0 && uri.AbsolutePath != "/",
                "Jev:Endpoint must be the full HTTPS evaluation URL, without credentials or fragment.");
        services.AddHttpClient<JevClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<JevOptions>>().Value.TimeoutSeconds))
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        return services;
    }

    public static IServiceCollection AddPageIndexClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<PageIndexOptions>().Bind(configuration.GetSection(PageIndexOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => Uri.TryCreate(o.Endpoint, UriKind.Absolute, out var uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps),
                "PageIndex:Endpoint must be an absolute HTTP or HTTPS URL.")
            .ValidateOnStart();
        services.AddHttpClient<PageIndexClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<PageIndexOptions>>().Value.TimeoutSeconds));
        return services;
    }

    /// <summary>
    /// Registers <see cref="OllayaClient"/>. Ollaya is optional, so a host starts without it; the endpoint
    /// is validated only once it is set.
    /// </summary>
    public static IServiceCollection AddOllayaClient(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<OllayaOptions>().Bind(configuration.GetSection(OllayaOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => !o.IsConfigured || (Uri.TryCreate(o.Endpoint, UriKind.Absolute, out var uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)),
                "Ollaya:Endpoint must be an absolute HTTP or HTTPS URL.")
            .ValidateOnStart();
        services.AddHttpClient<OllayaClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<OllayaOptions>>().Value.TimeoutSeconds));
        return services;
    }

    public static IServiceCollection AddContentSafety(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<ContentSafetyOptions>().Bind(configuration.GetSection(ContentSafetyOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => !o.Enabled || (Uri.TryCreate(o.Endpoint, UriKind.Absolute, out var uri) && uri.Scheme == "https"), "ContentSafety:Endpoint must be an HTTPS URL when enabled.")
            .Validate(o => !o.Enabled || o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "ContentSafety:ApiKey is required when managed identity is disabled.")
            .ValidateOnStart();
        services.AddHttpClient("ContentSafety", (sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<ContentSafetyOptions>>().Value.TimeoutSeconds));
        services.TryAddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<ContentSafetyOptions>>();
            var credential = new DefaultAzureCredential();
            return new ContentSafetyService(sp.GetRequiredService<IHttpClientFactory>().CreateClient("ContentSafety"),
                credential, sp.GetRequiredService<IDbContextFactory<SharePointIndexDbContext>>(), options);
        });
        return services;
    }
    public static IServiceCollection AddWebhookServices(this IServiceCollection services, IConfiguration configuration)
    {
        AddGraphClient(services);
        AddSharePointOptions(services, configuration);
        AddServiceBusOptions(services, configuration);
        services.AddMemoryCache();
        services.AddSingleton<SharePointClient>();
        services.AddSingleton<SubscriptionManager>();
        AddServiceBusClient(services);
        services.AddSingleton<IChangeSignalPublisher, ServiceBusChangeSignalPublisher>();
        return services;
    }

    /// <summary>
    /// Adds the full-text, vector, and hybrid query pipeline. Requires <see cref="AddWebhookServices"/> (or
    /// another registration that supplies <see cref="SharePointClient"/>) for the permission filter.
    /// </summary>
    public static IServiceCollection AddSearchQueryServices(this IServiceCollection services, IConfiguration configuration)
    {
        AddSearchOptions(services, configuration);
        AddOpenAiOptions(services, configuration);
        AddEmbeddingGenerator(services);
        AddSearchClient(services);
        services.AddSingleton<ISearchQueryStore, AzureSearchQueryStore>();
        return services;
    }

    /// <summary>
    /// Adds the chat assistant: conversation storage in SQL Server, and an agent on the Azure OpenAI
    /// chat deployment that can search the index and download files from it. Requires
    /// <see cref="AddSearchQueryServices"/> for the retrieval tool and <see cref="AddWebhookServices"/>
    /// for the permission filter behind it and for the Microsoft Graph client the download tool uses.
    /// </summary>
    public static IServiceCollection AddChatServices(this IServiceCollection services, IConfiguration configuration)
    {
        AddChatStorage(services, configuration);
        services.AddHttpClient<ChatTranscriptionService>(client => client.Timeout = TimeSpan.FromMinutes(2));
        services.AddOptions<ChatAgentHostingOptions>().Bind(configuration.GetSection(ChatAgentHostingOptions.SectionName))
            .ValidateDataAnnotations().ValidateOnStart();

        // ChatAgent:DefaultMode is only the default: each workspace or conversation chooses where its agent runs, so
        // the API's own agent is always registered and the Foundry one whenever its endpoint is configured.
        // Each mode's executor and file browser are keyed by mode, and the routers pick per conversation.
        services.AddLocalChatAgent(configuration);
        services.AddKeyedSingleton<IChatAgentExecutor>(ChatAgentExecutionMode.Local, (sp, _) => sp.GetRequiredService<ChatAgentService>());
        services.AddKeyedSingleton<IAgentFileBrowser>(ChatAgentExecutionMode.Local, (sp, _) => sp.GetRequiredService<WorkspaceAgentFileBrowser>());
        services.AddSingleton<IChatAgentModeSelector, ChatAgentModeSelector>();
        services.AddTransient<IChatAgentExecutor, RoutingChatAgentExecutor>();
        services.AddTransient<IAgentFileBrowser, RoutingAgentFileBrowser>();

        var hosting = configuration.GetSection(ChatAgentHostingOptions.SectionName).Get<ChatAgentHostingOptions>() ?? new ChatAgentHostingOptions();
        if (hosting.IsFoundryConfigured)
        {
            services.AddSingleton<TokenCredential>(_ => CreateDefaultAzureCredential());
            services.AddHttpClient("FoundryChatAgent", client => client.Timeout = Timeout.InfiniteTimeSpan)
                .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
            services.AddKeyedTransient<IChatAgentExecutor>(ChatAgentExecutionMode.Foundry, (sp, _) =>
            {
                var options = sp.GetRequiredService<IOptions<ChatAgentHostingOptions>>();
                return new FoundryChatAgentExecutor(
                    sp.GetRequiredService<IHttpClientFactory>().CreateClient("FoundryChatAgent"),
                    sp.GetRequiredService<TokenCredential>(), sp.GetRequiredService<IFoundrySessionRepository>(), options);
            });

            // The working directory is in the sandbox, so browsing it is a request to the host rather
            // than a disk read. Nothing in this process has that directory to read.
            services.AddKeyedTransient<IAgentFileBrowser>(ChatAgentExecutionMode.Foundry, (sp, _) => new FoundryAgentFileBrowser(
                sp.GetRequiredService<IHttpClientFactory>().CreateClient("FoundryChatAgent"),
                sp.GetRequiredService<TokenCredential>(),
                sp.GetRequiredService<IFoundrySessionRepository>(),
                sp.GetRequiredService<IOptions<ChatAgentHostingOptions>>()));
        }
        return services;
    }

    private static void AddChatStorage(IServiceCollection services, IConfiguration configuration)
    {
        services.AddPersistence(configuration);
        AddOpenAiOptions(services, configuration);
    }

    /// <summary>The Foundry process needs the same tools, but no webhooks, Service Bus, or remote executor.</summary>
    public static IServiceCollection AddHostedChatAgentServices(this IServiceCollection services, IConfiguration configuration)
    {
        AddGraphClient(services);
        // This host reads/writes documents; webhook URLs and subscription secrets don't apply here.
        services.AddOptions<SharePointOptions>().Bind(configuration.GetSection(SharePointOptions.SectionName))
            .Validate(o => new[] { o.TenantId, o.ClientId, o.ClientSecret, o.SiteHostname, o.SitePath, o.DocumentLibraryName }
                .All(value => !string.IsNullOrWhiteSpace(value)), "SharePoint document access settings are required.")
            .ValidateOnStart();
        services.AddMemoryCache();
        services.AddSingleton<SharePointClient>();
        services.AddSearchQueryServices(configuration);
        services.AddAttachmentFileServices(configuration);
        AddChatStorage(services, configuration);

        // The Foundry hosted session is itself the isolated environment, so its own disk is the workspace, and
        // this host only ever runs the agent itself.
        services.AddLocalChatAgent(configuration, hostedSession: true);
        services.AddSingleton<IChatAgentExecutor>(sp => sp.GetRequiredService<ChatAgentService>());
        services.AddSingleton<IAgentFileBrowser>(sp => sp.GetRequiredService<WorkspaceAgentFileBrowser>());
        return services;
    }

    private static IServiceCollection AddLocalChatAgent(this IServiceCollection services, IConfiguration configuration, bool hostedSession = false)
    {
        services.AddLocalWorkingDirectory(configuration);

        // Keep the resource client so each persisted agent can select its own chat deployment.
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value;
            return options.UseManagedIdentity
                ? new AzureOpenAIClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new AzureOpenAIClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });

        services.AddSingleton<AgentSharePointFiles>();
        services.AddOptions<DocumentIntelligenceOptions>().Bind(configuration.GetSection(DocumentIntelligenceOptions.SectionName))
            .Validate(o => string.IsNullOrWhiteSpace(o.Endpoint) || o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "DocumentIntelligence:ApiKey is required when an endpoint is configured and UseManagedIdentity is false.").ValidateOnStart();
        services.AddHttpClient<DocumentIntelligenceClient>();
        services.AddAgentWorkspaces(configuration, hostedSession);
        services.AddSingleton<WorkspaceAgentFileBrowser>();
        services.AddSingleton<ChatAgentContextLoader>();
        services.AddGraphRetrievalServices(configuration);

        // The outline tool is offered only where the PageIndex service is configured.
        if (!string.IsNullOrWhiteSpace(configuration[$"{PageIndexOptions.SectionName}:{nameof(PageIndexOptions.Endpoint)}"]))
        {
            services.AddPageIndexClient(configuration);
            services.AddSingleton<AgentDocumentOutlines>();
        }
        services.AddSingleton<ChatAgentService>();
        services.AddHttpClient(AgentHttpGet.ClientName, client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(AgentHttpGet.CreateHandler);
        services.AddSingleton<AgentHttpGet>();
        return services;
    }

    /// <summary>
    /// Where the agent's working directory lives (<c>AgentWorkspace:DefaultMode</c>). Local is the default and
    /// changes nothing. The isolated modes reach SharePointAgent.SandboxHost in an Azure Container Apps
    /// dynamic session or sandbox, one per chat workspace or conversation, with snapshots in Blob Storage
    /// keeping a dynamic session's files across its cooldown.
    /// </summary>
    private static IServiceCollection AddAgentWorkspaces(this IServiceCollection services, IConfiguration configuration, bool hostedSession)
    {
        services.AddSingleton<AgentFileSystem>();
        var mode = hostedSession
            ? AgentWorkspaceMode.Local
            : configuration.GetValue($"{AgentWorkspaceOptions.SectionName}:{nameof(AgentWorkspaceOptions.DefaultMode)}", AgentWorkspaceMode.Local);

        // DefaultMode is only the default: a workspace or conversation may choose any mode configured here. A
        // dynamic session pool keeps files only through snapshots, and created sandboxes are bound through
        // the same storage, so either one being choosable requires it.
        services.AddOptions<AgentWorkspaceOptions>().Bind(configuration.GetSection(AgentWorkspaceOptions.SectionName))
            .Configure(options => options.DefaultMode = mode)
            .ValidateDataAnnotations()
            .Validate(o => o.DefaultMode != AgentWorkspaceMode.DynamicSessions || o.DynamicSessions.IsConfigured,
                "AgentWorkspace:DynamicSessions:PoolManagementEndpoint must be the pool's HTTPS management endpoint.")
            .Validate(o => !o.DynamicSessions.IsConfigured || o.Snapshots.IsConfigured,
                "AgentWorkspace:Snapshots:ServiceUri (managed identity) or ConnectionString is required for dynamic sessions, whose files are otherwise lost after the cooldown.")
            .Validate(o => o.DefaultMode != AgentWorkspaceMode.Sandboxes || o.Sandboxes.IsConfigured,
                "AgentWorkspace:Sandboxes needs SubscriptionId, ResourceGroup, SandboxGroup, and DiskImageId to create a sandbox per workspace.")
            .Validate(o => !o.Sandboxes.IsConfigured || o.Sandboxes.UsesSharedSandbox || o.Snapshots.IsConfigured,
                "AgentWorkspace:Snapshots storage holds the per-workspace sandbox bindings; configure ServiceUri (managed identity) or ConnectionString.")
            .ValidateOnStart();

        // The Foundry host's session is itself the isolated environment, and a deployment with no isolated
        // mode configured has only this host's directory to offer.
        var configured = configuration.GetSection(AgentWorkspaceOptions.SectionName).Get<AgentWorkspaceOptions>() ?? new AgentWorkspaceOptions();
        if (hostedSession || (mode == AgentWorkspaceMode.Local && !configured.DynamicSessions.IsConfigured && !configured.Sandboxes.IsConfigured))
        {
            services.AddSingleton<IAgentWorkspaceProvider, LocalAgentWorkspaceProvider>();
            return services;
        }

        services.AddHttpClient(Workspaces.IsolatedAgentWorkspaceProvider.HttpClientName, client => client.Timeout = Timeout.InfiniteTimeSpan);
        services.AddSingleton<Workspaces.BlobWorkspaceStorage>();
        services.AddSingleton<Workspaces.IWorkspaceSnapshotStore>(sp => sp.GetRequiredService<Workspaces.BlobWorkspaceStorage>());
        services.AddSingleton<Workspaces.ISandboxRegistry>(sp => sp.GetRequiredService<Workspaces.BlobWorkspaceStorage>());
        services.AddHttpClient(Workspaces.AcaSandboxProvisioner.HttpClientName, client => client.Timeout = TimeSpan.FromSeconds(60));
        services.AddSingleton<Workspaces.ISandboxProvisioner>(sp =>
        {
            var options = sp.GetRequiredService<IOptions<AgentWorkspaceOptions>>();
            return new Workspaces.AcaSandboxProvisioner(
                sp.GetRequiredService<IHttpClientFactory>(),
                new DefaultAzureCredential(),
                // A shared development sandbox needs no bindings, and may run without workspace storage.
                options.Value.Snapshots.IsConfigured ? sp.GetRequiredService<Workspaces.ISandboxRegistry>() : new Workspaces.NoSandboxRegistry(),
                options,
                sp.GetRequiredService<Microsoft.Extensions.Logging.ILogger<Workspaces.AcaSandboxProvisioner>>());
        });
        services.AddSingleton<IAgentWorkspaceProvider>(sp =>
        {
            var options = sp.GetRequiredService<IOptions<AgentWorkspaceOptions>>();
            var settings = options.Value;
            TokenCredential? credential = settings.DynamicSessions.IsConfigured
                ? new DefaultAzureCredential()
                : null;

            // Each service is passed only when its mode is configured, so the provider offers exactly those modes.
            return new Workspaces.IsolatedAgentWorkspaceProvider(
                sp.GetRequiredService<IHttpClientFactory>(),
                sp.GetRequiredService<IDbContextFactory<SharePointIndexDbContext>>(),
                options,
                sp.GetRequiredService<IOptions<LocalWorkingDirectoryOptions>>(),
                sp.GetRequiredService<Microsoft.Extensions.Logging.ILogger<Workspaces.SandboxHostWorkspace>>(),
                credential,
                settings.Snapshots.IsConfigured ? sp.GetRequiredService<Workspaces.IWorkspaceSnapshotStore>() : null,
                settings.Sandboxes.IsConfigured ? sp.GetRequiredService<Workspaces.ISandboxProvisioner>() : null,
                settings.Snapshots.IsConfigured ? sp.GetRequiredService<Workspaces.ISandboxRegistry>() : null,
                sp.GetRequiredService<AgentFileSystem>());
        });
        return services;
    }

    /// <summary>
    /// The working directory options, bound by everything that puts a file in it: the chat agent and
    /// the attachment cache. Binding the same section twice is what the other shared options here do.
    /// </summary>
    private static IServiceCollection AddLocalWorkingDirectory(this IServiceCollection services, IConfiguration configuration)
    {
        // ValidateDataAnnotations does not recurse into Downloads, so its range is checked here.
        services.AddOptions<LocalWorkingDirectoryOptions>()
            .Bind(configuration.GetSection(LocalWorkingDirectoryOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(
                options => options.Downloads.MaxFileBytes is >= 1024 and <= 209_715_200,
                "LocalWorkingDirectory:Downloads:MaxFileBytes must be between 1024 and 209715200.")
            .ValidateOnStart();
        return services;
    }

    public static IServiceCollection AddAttachmentFileServices(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddLocalWorkingDirectory(configuration);
        services.AddContentSafety(configuration);
        services.Configure<SpeechOptions>(configuration.GetSection("Speech"));
        services.AddHttpClient("Speech", client => client.Timeout = TimeSpan.FromSeconds(120))
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.Configure<SharePointAgent.Application.TextToSpeechOptions>(configuration.GetSection("TextToSpeech"));
        services.AddHttpClient<SelfHostedSpeechService>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(220);
            client.MaxResponseContentBufferSize = 32 * 1024 * 1024;
        }).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.AddTransient(sp => new SpeechPlaygroundService(
            sp.GetRequiredService<IHttpClientFactory>().CreateClient("Speech"), new DefaultAzureCredential(),
            sp.GetRequiredService<IOptions<SpeechOptions>>()));
        services.AddPersistence(configuration);
        AddSearchOptions(services, configuration);
        AddOpenAiOptions(services, configuration);
        AddEmbeddingGenerator(services);
        services.AddOptions<UploadOptions>().Bind(configuration.GetSection(UploadOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => o.IsConfigured, "Uploads:ServiceUri is required with managed identity; otherwise Uploads:ConnectionString is required.")
            .Validate(o => o.ChunkOverlapCharacters < o.ChunkSizeCharacters, "Uploads chunk overlap must be smaller than chunk size.")
            .ValidateOnStart();
        services.AddOptions<MarkItDownOptions>().Bind(configuration.GetSection(MarkItDownOptions.SectionName))
            .ValidateDataAnnotations()
            .Validate(o => o.IsConfigured, "MarkItDown:Endpoint is required to index uploaded chat attachments.")
            .ValidateOnStart();
        services.AddHttpClient<MarkItDownClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<MarkItDownOptions>>().Value.TimeoutSeconds));
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<UploadOptions>>().Value;
            return options.UseManagedIdentity
                ? new BlobServiceClient(new Uri(options.ServiceUri!), CreateDefaultAzureCredential())
                : new BlobServiceClient(options.ConnectionString!);
        });
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<SearchOptions>>().Value;
            return options.UseManagedIdentity
                ? new SearchIndexClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new SearchIndexClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });
        services.AddSingleton<AttachmentContentCache>();
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value;
            return options.UseManagedIdentity
                ? new AzureOpenAIClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new AzureOpenAIClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });
        services.TryAddSingleton<GraphChatUsageRecorder>();
        services.AddKeyedTransient<IChatClient>("llm-playground-azure", (sp, _) =>
        {
            var deployment = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value.ChatDeployment;
            var client = sp.GetRequiredService<AzureOpenAIClient>().GetChatClient(deployment).AsIChatClient();
            var recorder = sp.GetRequiredService<GraphChatUsageRecorder>();
            return new TrackedChatClient(client,
                (usage, ct) => recorder.RecordAsync(deployment, "llm.playground", usage, ct),
                sp.GetRequiredService<Microsoft.Extensions.Logging.ILogger<TrackedChatClient>>());
        });
        services.AddTransient<IVideoDirector, VideoDirector>();
        services.AddKeyedSingleton<IVideoDirector>("gemma", (sp, _) =>
            LlmEndpoint.CreateDirector(sp.GetRequiredService<IConfiguration>(), "gemma"));
        services.AddKeyedSingleton<IVideoDirector>("qwen4", (sp, _) =>
            LlmEndpoint.CreateDirector(sp.GetRequiredService<IConfiguration>(), "qwen4"));
        services.AddHttpClient("LlmPlayground", client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.AddHttpClient("AiAvatarPlayground", client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
            client.MaxResponseContentBufferSize = 8 * 1024 * 1024;
        })
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.AddTransient<AttachmentImageService>();
        AddImageExtractor(services);
        services.AddTransient<AttachmentPdfService>();
        services.AddOptions<DocumentIntelligenceOptions>().Bind(configuration.GetSection(DocumentIntelligenceOptions.SectionName))
            .Validate(o => string.IsNullOrWhiteSpace(o.Endpoint) || o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "DocumentIntelligence:ApiKey is required when an endpoint is configured and UseManagedIdentity is false.").ValidateOnStart();
        services.AddHttpClient<DocumentIntelligenceClient>();
        services.AddSingleton<ChatMessageAttachmentFileService>();
        services.AddSingleton<IAgentSkillFileStorage, AgentSkillFileStorage>();
        services.AddOptions<AgentSkillCacheOptions>().Bind(configuration.GetSection(AgentSkillCacheOptions.SectionName))
            .ValidateDataAnnotations().ValidateOnStart();
        services.AddSingleton<AgentSkillFileCache>();
        services.AddSingleton<AgentSkillStore>();
        return services;
    }

    /// <summary>
    /// Adds operator access to the worker's SQL Server state. Indexed-file views are read-only;
    /// delta checkpoints can also be reset or deleted. Both come from the persistence layer's
    /// repositories, so this is the database registration and nothing more — it stays as its own call
    /// because it says why the API needs the database, which <c>AddPersistence</c> alone does not.
    /// </summary>
    public static IServiceCollection AddIndexStateServices(this IServiceCollection services, IConfiguration configuration) =>
        services.AddPersistence(configuration);

    /// <summary>
    /// Adds targeted reindexing to the API. The API already registers Graph, search, embeddings, MarkItDown,
    /// and the database through its other service groups; this adds the worker's extraction pipeline.
    /// </summary>
    public static IServiceCollection AddIndexedFileReindexServices(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<DocumentIntelligenceOptions>().Bind(configuration.GetSection(DocumentIntelligenceOptions.SectionName))
            .Validate(o => string.IsNullOrWhiteSpace(o.Endpoint) || o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "DocumentIntelligence:ApiKey is required when an endpoint is configured and UseManagedIdentity is false.").ValidateOnStart();
        services.AddOptions<ProcessorOptions>().Bind(configuration.GetSection(ProcessorOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.ChunkOverlapCharacters < o.ChunkSizeCharacters, "Chunk overlap must be smaller than chunk size.")
            .Validate(o => o.AllowedFileExtensions.Any(x => !string.IsNullOrWhiteSpace(x)), "Processor:AllowedFileExtensions must list at least one file extension.").ValidateOnStart();
        services.AddOptions<ContentExtractionOptions>().Bind(configuration.GetSection(ContentExtractionOptions.SectionName));
        AddOpenAiOptions(services, configuration);
        services.TryAddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value;
            return options.UseManagedIdentity
                ? new AzureOpenAIClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new AzureOpenAIClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });
        services.AddHttpClient<DocumentIntelligenceClient>();
        services.AddSingleton<IPdfExtractor, PdfExtractor>();
        services.AddSingleton<IDocxExtractor, DocxExtractor>();
        services.AddSingleton<IPptxExtractor, PptxExtractor>();
        services.AddSingleton<IXlsxExtractor, XlsxExtractor>();
        AddImageExtractor(services);
        services.AddSingleton<IContentExtractor, ContentExtractor>();
        services.AddSingleton<ISearchIndexStore, AzureSearchIndexStore>();
        services.AddGraphIndexingSignal(configuration);
        services.AddSingleton<ISharePointChangeProcessor, SharePointChangeProcessor>();
        return services;
    }

    /// <summary>
    /// Reads the independent change-signal listener switch before options are available.
    /// </summary>
    public static bool IsChangeSignalListenerEnabled(this IConfiguration configuration) =>
        configuration.GetValue($"{ProcessorOptions.SectionName}:{nameof(ProcessorOptions.ChangeSignalListenerEnabled)}", true);

    public static IServiceCollection AddChangeProcessorServices(this IServiceCollection services, IConfiguration configuration)
    {
        AddGraphClient(services);
        AddSharePointOptions(services, configuration);
        AddServiceBusOptions(services, configuration);
        AddSearchOptions(services, configuration);
        AddOpenAiOptions(services, configuration);
        services.AddPersistence(configuration);
        services.AddOptions<DocumentIntelligenceOptions>().Bind(configuration.GetSection(DocumentIntelligenceOptions.SectionName))
            .Validate(o => string.IsNullOrWhiteSpace(o.Endpoint) || o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "DocumentIntelligence:ApiKey is required when an endpoint is configured and UseManagedIdentity is false.").ValidateOnStart();
        services.AddOptions<MarkItDownOptions>().Bind(configuration.GetSection(MarkItDownOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.IsConfigured, "MarkItDown:Endpoint is required; DOCX, PPTX, and XLSX files are converted to markdown by the MarkItDown service.").ValidateOnStart();
        services.AddOptions<ProcessorOptions>().Bind(configuration.GetSection(ProcessorOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.ChunkOverlapCharacters < o.ChunkSizeCharacters, "Chunk overlap must be smaller than chunk size.")
            .Validate(o => o.AllowedFileExtensions.Any(x => !string.IsNullOrWhiteSpace(x)), "Processor:AllowedFileExtensions must list at least one file extension.").ValidateOnStart();
        services.AddOptions<ContentExtractionOptions>().Bind(configuration.GetSection(ContentExtractionOptions.SectionName));
        services.TryAddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value;
            return options.UseManagedIdentity
                ? new AzureOpenAIClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new AzureOpenAIClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });
        services.AddMemoryCache();
        services.AddSingleton<SharePointClient>();
        services.AddSingleton<SubscriptionManager>();
        services.AddHttpClient<DocumentIntelligenceClient>();

        // Conversion of a large file is a single long request, so the client carries its own timeout
        // rather than the 100 second default.
        services.AddHttpClient<MarkItDownClient>((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(sp.GetRequiredService<IOptions<MarkItDownOptions>>().Value.TimeoutSeconds));
        services.AddSingleton<IPdfExtractor, PdfExtractor>();
        services.AddSingleton<IDocxExtractor, DocxExtractor>();
        services.AddSingleton<IPptxExtractor, PptxExtractor>();
        services.AddSingleton<IXlsxExtractor, XlsxExtractor>();
        AddImageExtractor(services);
        services.AddSingleton<IContentExtractor, ContentExtractor>();
        AddEmbeddingGenerator(services);

        AddServiceBusClient(services);
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<SearchOptions>>().Value;
            return options.UseManagedIdentity
                ? new SearchIndexClient(new Uri(options.Endpoint), CreateDefaultAzureCredential())
                : new SearchIndexClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!));
        });
        AddSearchClient(services);
        services.AddSingleton<ISearchIndexStore, AzureSearchIndexStore>();
        services.AddGraphIndexingSignal(configuration);
        services.AddSingleton<ISharePointChangeProcessor, SharePointChangeProcessor>();
        return services;
    }

    internal static TokenCredential CreateDefaultAzureCredential()
    {
        return new DefaultAzureCredential();
    }

    private static void AddSharePointOptions(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<SharePointOptions>().Bind(configuration.GetSection(SharePointOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => !o.SubscriptionRenewalEnabled || !string.IsNullOrWhiteSpace(o.NotificationUrl), "SharePoint:NotificationUrl is required when SubscriptionRenewalEnabled is true.").ValidateOnStart();
    }

    private static void AddSearchOptions(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<SearchOptions>().Bind(configuration.GetSection(SearchOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "AzureSearch:ApiKey is required when UseManagedIdentity is false.").ValidateOnStart();
    }

    private static void AddOpenAiOptions(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<OpenAiOptions>().Bind(configuration.GetSection(OpenAiOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.UseManagedIdentity || !string.IsNullOrWhiteSpace(o.ApiKey), "AzureOpenAI:ApiKey is required when UseManagedIdentity is false.")
            .Validate(o => IsResourceRootEndpoint(o.Endpoint), "AzureOpenAI:Endpoint must be the resource endpoint without an API path, for example https://<resource>.services.ai.azure.com; the SDK appends the deployment path itself, so a base URL ending in /openai/v1 returns 404.").ValidateOnStart();
    }

    /// <summary>
    /// Registers the concrete <see cref="ImageExtractor"/> alongside <see cref="IImageExtractor"/>, so the
    /// SharePoint pipeline and the attachment service share one instance.
    /// </summary>
    private static void AddImageExtractor(IServiceCollection services)
    {
        services.TryAddSingleton<ImageExtractor>();
        services.TryAddSingleton<IImageExtractor>(sp => sp.GetRequiredService<ImageExtractor>());
    }

    /// <summary>
    /// Registers the Azure OpenAI embedding generator. <c>AzureSearch:VectorDimensions</c> becomes the
    /// generator's default dimension count, so the index definition and the embeddings cannot drift apart.
    /// </summary>
    private static void AddEmbeddingGenerator(IServiceCollection services)
    {
        services.AddSingleton<IEmbeddingGenerator<string, Embedding<float>>>(sp =>
        {
            var options = sp.GetRequiredService<IOptions<OpenAiOptions>>().Value;
            var dimensions = sp.GetRequiredService<IOptions<SearchOptions>>().Value.VectorDimensions;

            // The service version travels with the Azure OpenAI package rather than with configuration.
            var clientOptions = new AzureOpenAIClientOptions();
            var client = options.UseManagedIdentity
                ? new AzureOpenAIClient(new Uri(options.Endpoint), CreateDefaultAzureCredential(), clientOptions)
                : new AzureOpenAIClient(new Uri(options.Endpoint), new AzureKeyCredential(options.ApiKey!), clientOptions);
            return new TrackedEmbeddingGenerator(
                client.GetEmbeddingClient(options.EmbeddingDeployment).AsIEmbeddingGenerator(dimensions),
                sp.GetRequiredService<IDbContextFactory<SharePointIndexDbContext>>(), options.EmbeddingDeployment);
        });
    }

    /// <summary>
    /// True when the endpoint is the resource root the Azure OpenAI SDK expects. The SDK appends the
    /// deployment path itself, so a configured path such as the Foundry portal's <c>/openai/v1</c> base URL
    /// would be doubled into <c>/openai/v1/openai/deployments/...</c> and return 404 on every request.
    /// </summary>
    private static bool IsResourceRootEndpoint(string endpoint) =>
        !Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) || uri.AbsolutePath.Trim('/').Length == 0;

    private static void AddSearchClient(IServiceCollection services)
    {
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<SearchOptions>>().Value;
            return options.UseManagedIdentity
                ? new SearchClient(new Uri(options.Endpoint), options.SharePointIndexName, CreateDefaultAzureCredential())
                : new SearchClient(new Uri(options.Endpoint), options.SharePointIndexName, new AzureKeyCredential(options.ApiKey!));
        });
    }

    /// <summary>
    /// Binds and validates the required Service Bus connection settings.
    /// </summary>
    private static void AddServiceBusOptions(IServiceCollection services, IConfiguration configuration)
    {
        var options = services.AddOptions<ServiceBusOptions>().Bind(configuration.GetSection(ServiceBusOptions.SectionName)).ValidateDataAnnotations()
            .Validate(o => o.IsConfigured, "ServiceBus:FullyQualifiedNamespace is required with managed identity; otherwise ServiceBus:ConnectionString is required.");
        options.ValidateOnStart();
    }

    private static void AddServiceBusClient(IServiceCollection services)
    {
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<ServiceBusOptions>>().Value;
            return options.UseManagedIdentity
                ? new ServiceBusClient(options.FullyQualifiedNamespace!, CreateDefaultAzureCredential())
                : new ServiceBusClient(options.ConnectionString!);
        });
    }

    private static void AddGraphClient(IServiceCollection services)
    {
        services.TryAddSingleton<IProtectedFileService, ProtectedFileService>();
        services.TryAddSingleton<SensitivityLabelCatalog>();
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<SharePointOptions>>().Value;
            var credential = new ClientSecretCredential(options.TenantId, options.ClientId, options.ClientSecret);
            return new GraphServiceClient(credential, ["https://graph.microsoft.com/.default"]);
        });
    }
}
