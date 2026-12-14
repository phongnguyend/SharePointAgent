# Text-to-video deployments

Each model has a separate Container App, managed environment, pull identity, key, image repository, Bicep entry point, and GitHub workflows. They reuse ACR and Log Analytics from `infra-<environment>`.

| Purpose | Wan21 | SelfForcing | LTX2 |
| --- | --- | --- | --- |
| CI | `wan21-ci.yml` | `self-forcing-ci.yml` | `ltx2-ci.yml` |
| Infrastructure | `infra-wan21.yml` | `infra-self-forcing.yml` | `infra-ltx2.yml` |
| Sync weights | `sync-wan21.yml` | `sync-self-forcing.yml` | `sync-ltx2.yml` |
| Release | `release-wan21.yml` | `release-self-forcing.yml` | `release-ltx2.yml` |
| Start/stop/restart/status | `manage-wan21.yml` | `manage-self-forcing.yml` | `manage-ltx2.yml` |
| Deployment | `video-wan21-<environment>` | `video-self-forcing-<environment>` | `video-ltx2-<environment>` |
| ACR repository | `text-to-video/wan21` | `text-to-video/self-forcing` | `text-to-video/ltx2` |
| GitHub environment secret | `VIDEO_WAN21_API_KEY` | `VIDEO_SELF_FORCING_API_KEY` | `VIDEO_LTX2_API_KEY` |

## Setup

1. Deploy shared infrastructure. Configure the existing `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` OIDC secrets and optional `AZURE_RESOURCE_GROUP` variable in `dev` or `test`. The deployment identity needs ACR build access, resource deployment access, and permission to grant AcrPull to the new managed identity.
2. Set each model's API-key secret to a random token of at least 32 non-whitespace characters. Keys become Container App secrets, never image contents.
3. Review the model's `parameters.dev.json` / `parameters.test.json`. Defaults target Sweden Central; check [serverless GPU availability and quota](https://learn.microsoft.com/azure/container-apps/gpu-serverless-overview) for `Consumption-GPU-NC24-A100`. Each running model uses one A100 and 8 vCPU. LTX2 requests 128 GiB of host RAM. The other models request 64 GiB each. Running all three requires three GPUs of quota.
4. Run **Sync - Text to Video** for the selected model and environment. This provisions Premium Files and uploads the pinned weights without starting a GPU. Existing apps can keep serving their current image during sync.
5. Run **Release - Text to Video** for that model with **rebuild** unchecked. The release provisions the app, builds or reuses the runtime image, deploys by digest and tests generation. SelfForcing also tests incremental output. LTX2 checks video decoding and non-silent audio.
6. Run **Release - API** and **Release - Frontend**. API release resolves model deployment endpoints and maps the matching GitHub secrets into API settings. Open **Playgrounds → Video** as Global Admin. Undeployed models remain unconfigured.

The optional infrastructure workflow provisions a CPU placeholder on first use. Reruns preserve the deployed image and checkpoint, including legacy images with bundled weights. Sync, infrastructure, release and management share one lock per model and environment. Different models can run concurrently, subject to available build agents and GPU quota. Finish shared infrastructure and ACR capacity changes before starting parallel releases.

## Premium Files

Each sync uses [weights.bicep](shared/weights.bicep) to provision a dedicated Premium LRS FileStorage account in the model region and an SMB share named `weights`. Wan21 and SelfForcing each provision 100 GiB. LTX2 provisions 200 GiB per environment. This leaves space for a second version during rollout. Provisioned storage is billed even when apps are stopped. Check **Report - Capacity** for allocations.

The existing OIDC identity needs storage account and share deployment permissions and `Microsoft.Storage/storageAccounts/listKeys/action`. Shared key access must be enabled. The GitHub runner uploads over HTTPS to the account's public endpoint. Azure Container Apps uses the account key for a read-only SMB mount. The key stays out of deployment outputs and container variables.

Each model's `weights.json` selects a pinned revision and packaging format. SelfForcing includes both the Wan base revision and the DMD revision in its directory name. Sync writes one shard at a time and creates `_ready` only after all uploads succeed. Repeat sync skips a completed version. After an interrupted sync, rerun it to reuse verified shards. Bump the format when changing packaging, or the revision when upgrading the model. Run sync and release again. Neither change alone invalidates the runtime image. Keep old directories for rollback and remove unused versions manually once no revision needs them. Monitor available share capacity before adding versions.

To roll back a mounted deployment, use the previous image digest together with its `weightsAccount` and `weightsVersion`. Release logs record all three. A new checkpoint creates a new app revision through the volume subpath even if the image digest stays the same.

## Operations

Release workflows reuse an image when its `content-…` tag exists in the model's ACR repository. The tag hashes the model folder, shared service and `.dockerignore`, excluding documentation, tests and local Python caches. Older run-specific tags require a first build under the new scheme. After a successful push, retry a failed deployment with **rebuild** unchecked and the same build inputs. Check **rebuild** to refresh external dependencies or base images even when inputs are unchanged.

After building or reusing an image, the workflow signs in again, resolves the tag to an immutable digest, deploys it and runs the smoke test.

Use each model's **Manage - Text to Video - …** workflow with `start`, `stop`, `restart`, or `status`. Inference keeps **one warm replica** because jobs/files are local, incurring GPU cost even when idle. Stop it when unneeded; stopped apps cannot wake on requests. Stop, restart, and releases discard jobs/results. Start waits for the Azure running state; `/health` separately confirms model readiness.

Do not raise replica/worker counts or enable scale-to-zero without moving job state and files to shared durable storage. Results expire after one hour. Native ingress uses HTTPS and a bearer key; the main API enforces Global Admin and owner isolation.

Changing location creates new resources. Run sync in the new region and then release before cleaning up the old resources. Infrastructure runs do not build images.

Local contract tests and Bicep compilation cannot validate Azure quota, GPU startup, inference quality, or real-time throughput; those need the release smoke test and workload measurements. See [service contracts and local Docker commands](../../backend/TextToVideo/README.md).
