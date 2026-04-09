/**
 * Round-robin SUI RPC client
 *
 * Rotates through multiple public RPC endpoints to avoid 429 rate limiting.
 * Falls back to next endpoint on failure.
 */

import { SuiClient } from "@mysten/sui/client";

const PUBLIC_RPC_ENDPOINTS = [
  "https://fullnode.mainnet.sui.io:443",
  "https://sui-mainnet.gateway.tatum.io/",
  "https://1rpc.io/sui",
  "https://sui-rpc.publicnode.com/",
  "https://sui.blockpi.network/v1/rpc/public",
  "https://sui-mainnet-endpoint.blockvision.org/",
  "https://mainnet-rpc.sui.chainbase.online/",
  "https://sui-mainnet.nodeinfra.com/",
  "https://endpoints.omniatech.io/v1/sui/mainnet/public/",
  "https://sui.api.onfinality.io/public/",
  "https://sui.api.pocket.network/",
];

/**
 * Create a SuiClient with round-robin RPC rotation.
 *
 * On each RPC call, the underlying transport cycles to the next endpoint.
 * If a request fails (429, network error), it retries on the next endpoint.
 *
 * @param endpoints - Custom endpoint list (defaults to public RPCs)
 * @param maxRetries - Max retries per request (defaults to endpoints.length)
 * @returns SuiClient instance with round-robin transport
 *
 * @example
 * ```typescript
 * const client = createRoundRobinClient();
 * const balance = await client.getBalance({ owner: address });
 * ```
 */
export function createRoundRobinClient(
  endpoints?: string[],
  maxRetries?: number,
): SuiClient {
  const urls = endpoints ?? PUBLIC_RPC_ENDPOINTS;
  const retries = maxRetries ?? urls.length;
  let index = 0;

  // Custom transport that rotates endpoints
  const transport = {
    async request(input: { method: string; params: unknown[] }) {
      let lastError: Error | null = null;

      for (let attempt = 0; attempt < retries; attempt++) {
        const url = urls[index % urls.length];
        index++;

        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: input.method,
              params: input.params,
            }),
          });

          if (res.status === 429) {
            lastError = new Error(`429 rate limited: ${url}`);
            continue;
          }

          if (!res.ok) {
            lastError = new Error(`HTTP ${res.status}: ${url}`);
            continue;
          }

          const json = await res.json();
          if (json.error) {
            throw new Error(json.error.message ?? JSON.stringify(json.error));
          }

          return json.result;
        } catch (err: any) {
          lastError = err;
          // Network error → try next endpoint
          continue;
        }
      }

      throw lastError ?? new Error("All RPC endpoints failed");
    },
  };

  return new SuiClient({ transport } as any);
}
