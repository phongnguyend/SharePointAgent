FROM mcr.microsoft.com/dotnet/sdk:11.0-resolute AS build
WORKDIR /source
COPY ["backend/SharePointAgent.Domain/SharePointAgent.Domain.csproj", "backend/SharePointAgent.Domain/"]
COPY ["backend/SharePointAgent.Application/SharePointAgent.Application.csproj", "backend/SharePointAgent.Application/"]
COPY ["backend/SharePointAgent.Persistence/SharePointAgent.Persistence.csproj", "backend/SharePointAgent.Persistence/"]
COPY ["backend/SharePointAgent.Infrastructure/SharePointAgent.Infrastructure.csproj", "backend/SharePointAgent.Infrastructure/"]
COPY ["backend/SharePointAgent.AgentHost/SharePointAgent.AgentHost.csproj", "backend/SharePointAgent.AgentHost/"]
RUN dotnet restore "backend/SharePointAgent.AgentHost/SharePointAgent.AgentHost.csproj"
COPY . .
RUN dotnet publish "backend/SharePointAgent.AgentHost/SharePointAgent.AgentHost.csproj" \
    --configuration Release --output /app/publish --no-restore /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:11.0-resolute AS final
COPY --from=build /usr/share/powershell /usr/share/powershell
RUN apt-get update && apt-get install -y --no-install-recommends python3 nodejs dnsutils libatomic1 libgsf-1-114 libgmime-3.0-0t64 libcurl4t64 libssl3t64 libsecret-1-0 && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/share/powershell/pwsh /usr/bin/pwsh
WORKDIR /app
ENV ASPNETCORE_HTTP_PORTS=8088
EXPOSE 8088
# Stay on the base image's default (root) user rather than $APP_UID: Foundry mounts the session
# sandbox at $HOME (for example /home/session) owned for root, and a non-root user gets
# "Access to the path ... is denied" the first time a tool tries to create a directory under it.
COPY --from=build /app/publish .
ENTRYPOINT ["dotnet", "SharePointAgent.AgentHost.dll"]
