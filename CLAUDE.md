# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Multi-protocol DeFi SDK for Sui blockchain. Builds atomic leverage/deleverage transactions using flash loans (always from Scallop) and DEX swap aggregation (7k Protocol). Supports three lending protocols: Suilend, Navi, Scallop.

## Commands

```bash
npm run build              # CJS + ESM (tsc && tsc -p tsconfig.esm.json)
npm test                   # vitest run (unit tests, 60s timeout per test)
npm run test:watch         # vitest in watch mode
npm run test:coverage      # vitest with v8 coverage
npm run lint               # eslint src --ext .ts

# Run a single test file
npx vitest run src/__tests__/leverage.test.ts

# E2E (requires .env with SECRET_KEY and SUI_RPC_URL)
npm run e2e                # dry-run all protocols
npm run e2e:execute        # execute on-chain (costs gas)
npm run e2e:leverage       # dry-run leverage only
npm run e2e:deleverage     # dry-run deleverage only
```

Tests live in `src/__tests__/`. Vitest config: `vitest.config.ts`. Tests that hit RPC have 60s timeout.

### Example Testing (leverage/deleverage on-chain)

```bash
# 1. Run strategy (env vars override .env settings)
TX_MODE=dryrun LEVERAGE_PROTOCOL=navi npm run example:leverage     # dry-run first
TX_MODE=exec   LEVERAGE_PROTOCOL=navi npm run example:leverage     # execute on-chain
TX_MODE=exec   LEVERAGE_PROTOCOL=navi npm run example:deleverage   # close position

# 2. Validate TX against expected flow (requires BLOCKBERRY_API_TOKEN in .env)
npx tsx scripts/validate_leverage_tx.ts <txDigest>
```

`.env` settings: `LEVERAGE_PROTOCOL` (suilend|navi|scallop), `LEVERAGE_DEPOSIT_COIN_TYPE`, `LEVERAGE_DEPOSIT_VALUE_USD`, `LEVERAGE_MULTIPLIER`, `TX_MODE` (dryrun|exec).

Validation script checks that on-chain TX commands match the intended flow (flash loan → oracle → swap → deposit → borrow → repay). Raw TX data saved to `tmp/debug/`.

Peer dependencies (`@mysten/sui`, `@7kprotocol/sdk-ts`) must be installed by the consuming project.

## Architecture

### Entry Point

`DefiDashSDK` class in `src/sdk.ts` — instantiated via `DefiDashSDK.create(suiClient, keypairOrAddress)`. Supports both Node.js (keypair) and browser (address string + wallet adapter) modes.

### Protocol Adapter Pattern

All protocols implement `ILendingProtocol` (defined in `src/types/protocol.ts`) directly — no shared base class. Each adapter is in `src/protocols/{suilend,navi,scallop}/adapter.ts`, with a companion `client.ts` that handles moveCall composition. Adding a protocol means implementing all `ILendingProtocol` methods.

Scallop has an extended interface `IScallopProtocol` for obligation management (unstake, direct moveCall access).

### Strategy Layer

- `src/strategies/leverage.ts` — generic leverage: flash loan → oracle refresh → 7k swap → deposit → borrow → repay
- `src/strategies/deleverage.ts` — generic deleverage; Scallop has a dedicated path (`buildScallopDeleverageTransaction`)
- `src/strategies/leverage-preview.ts` — preview without building TX
- `src/strategies/leverage-route.ts` — find best protocol/route by APY
- `src/strategies/common.ts` — shared helpers (swap quote, fee buffer calculations)

### Flash Loans

Always sourced from Scallop via `ScallopFlashLoanClient` (`src/protocols/scallop/flash-loan.ts`). Always USDC-denominated. Must be repaid in the same PTB or the transaction reverts.

### Protocol Reference Sources (`tmp/`)

Upstream SDK source code and Move smart contracts are vendored in `tmp/` for reference when debugging adapter behavior or understanding on-chain logic:

| Path                    | Contents                                                               |
| ----------------------- | ---------------------------------------------------------------------- |
| `tmp/suilend/sdk/`      | Suilend monorepo (SDK in `sdk/`, frontend, liquidator)                 |
| `tmp/suilend/contract/` | Suilend Move contracts (`contracts/`), math docs                       |
| `tmp/navi/sdk/`         | Navi SDK monorepo (`packages/`)                                        |
| `tmp/navi/contract/`    | Navi Move modules (`lending_core/`, `oracle/`, `volo_liquid_staking/`) |
| `tmp/scallop/sdk/`      | Scallop SDK (`src/`) with tests                                        |
| `tmp/scallop/contract/` | Scallop Move contracts (`contracts/`, `sui-elements/`)                 |
| `tmp/7k/sdk/`           | 7k swap aggregator SDK                                                 |

Use these when you need to trace how a protocol SDK builds transactions, understand Move abort codes, or verify on-chain struct layouts. These are read-only references — do not modify.

### Move 학습용 더미 컨트랙트 (`docs/presentation/dummy_contract/`)

Sui Move 패턴을 학습하거나 발표 시 데모용으로 사용하는 독립 Move 프로젝트. Move 패턴을 테스트 코드로 확인하고 싶을 때는 반드시 이 경로에 작성한다.

```bash
cd docs/presentation/dummy_contract && sui move test   # 테스트 실행
```

새로운 Move 패턴 학습 시: `sources/`에 패턴 모듈 추가 → `tests/`에 테스트 작성 → `sui move test`로 검증.

## Dependency Constraints

- `@suilend/sdk` pinned to v1.x — v2.0 requires `@mysten/sui` v2.x, but `@7kprotocol/sdk-ts` only supports `@mysten/sui` ^1.44.0
- `@scallop-io/sui-scallop-sdk` pinned to v2.3.14-rc.1 — v2.4.0 is ESM-only, incompatible with this CJS project
- `@naviprotocol/lending` — oracle configs change without notice on minor bumps; if `oracle_pro::update_single_price` abort 0 appears, update to latest
- Project is CJS (`"type": "commonjs"`) with a separate ESM build via `tsconfig.esm.json`

