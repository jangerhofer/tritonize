interface AssetsBinding {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>
}

interface WorkerEnv {
  ASSETS: AssetsBinding
}

const worker = {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const assetResponse = await env.ASSETS.fetch(request)
    if (assetResponse.status !== 404) {
      return assetResponse
    }

    // Fallback to index for clean URLs.
    const url = new URL(request.url)
    const isDocumentRequest = request.method === 'GET' && !url.pathname.includes('.')
    if (!isDocumentRequest) {
      return assetResponse
    }

    return env.ASSETS.fetch(new Request(`${url.origin}/index.html`, request))
  },
}

export default worker
