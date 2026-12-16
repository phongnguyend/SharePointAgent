# Gemma

The LLM playground sends one text prompt and optional system instructions per request and streams the response. Video Studio also offers Gemma as its director. Azure OpenAI remains the default. Only new plans use the selected director. A failed request never silently switches providers.

The initial deployment runs [Gemma 4 26B-A4B IT](https://huggingface.co/google/gemma-4-26B-A4B-it) with a [Q4_K_M GGUF](https://huggingface.co/lmstudio-community/gemma-4-26B-A4B-it-GGUF) under llama.cpp. It is text only, with one inference slot and a 49,152 token context. The deployed container requests an A100 with 8 vCPU and 64 GiB of host memory.

## Deployment

1. Deploy shared infrastructure. Set the GitHub environment secret `LLM_GEMMA_API_KEY` to a unique random key of at least 32 printable ASCII characters without whitespace.
2. Run **Deploy - LLM - Gemma Infrastructure**, **Sync - LLM - Gemma**, then **Release - LLM - Gemma**. The sync step streams the pinned GGUF directly into Standard Azure Files and verifies its SHA-256. The share quota is 64 GiB. Re-run Sync when the manifest changes.
3. Run **Release - API** and publish the frontend. For local API configuration, use `LLM__Gemma__Endpoint` (the root HTTPS URL from the release summary) and `LLM__Gemma__ApiKey` (the same secret). The service exposes an OpenAI-compatible /v1/chat/completions endpoint with the alias gemma.
4. Use **Manage - LLM - Gemma** to check status, stop, start or restart. The inference deployment keeps a warm replica until stopped. Check **Report capacity** for configuration.

For a region change, Infrastructure stages a bootstrap in the new region and leaves an existing target app intact. The API and Manage workflows continue to read the previous app deployment until the model release updates it. Run **Sync**, then **Release** for the model in the selected environment. After the speech or inference check passes, run **Release - API**. The old app and storage remain in Azure.

The workflows use `.github/scripts/release-llm.ps1` and `.github/scripts/manage-llm.ps1`. The registry repository is `llm/gemma`. Build pool capacity remains manual. The release workflow signs in again after the build and deploys by digest.

To run locally, stage the weights on a machine with enough disk space and a CUDA GPU. Set LLAMA_API_KEY in your shell before starting the container.

```sh
python .github/scripts/check-model.py backend/LLM/Gemma ./gemma-weights
docker build -t gemma-local backend/LLM/Gemma
docker run --rm --gpus all -e LLAMA_API_KEY -v "$PWD/gemma-weights:/models:ro" -p 127.0.0.1:8000:8000 gemma-local
```
