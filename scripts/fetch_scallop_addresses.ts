/**
 * Scallop API에서 flash loan에 필요한 Object 주소들을 가져오는 스크립트
 *
 * Usage: npx tsx scripts/fetch_scallop_addresses.ts
 *
 * Scallop은 모든 on-chain Object 주소를 중앙 API로 관리한다.
 * 이 스크립트는 API 한 번 호출로 flash loan에 필요한 주소를 추출하는 과정을 보여준다.
 */

const SCALLOP_ADDRESS_ID = "67c44a103fe1b8c454eb9699";
const API_URL = `https://sui.apis.scallop.io/addresses/${SCALLOP_ADDRESS_ID}`;

async function main() {
  console.log("=== Scallop API Address Fetch ===\n");
  console.log(`GET ${API_URL}\n`);

  // 1. API 호출 (단 한 번)
  const res = await fetch(API_URL);
  const data = await res.json();

  const core = data.mainnet.core;

  // 2. Flash Loan에 필요한 핵심 Object 주소 추출
  const flashLoanAddresses = {
    protocolPkg: core.packages.protocol.id,
    version: core.version,
    market: core.market,
    coinDecimalsRegistry: core.coinDecimalsRegistry,
    xOracle: core.oracles?.xOracle,
  };

  console.log("── Flash Loan 핵심 주소 ──");
  console.log(JSON.stringify(flashLoanAddresses, null, 2));

  // 3. 지원 코인 목록 및 coinType 추출
  const coins = core.coins as Record<string, any>;
  const coinTypes: Record<string, string> = {};
  for (const [name, info] of Object.entries(coins)) {
    if (info.coinType) {
      coinTypes[name] = info.coinType;
    }
  }

  console.log(`\n── 지원 코인 (${Object.keys(coinTypes).length}개) ──`);
  // 주요 코인만 표시
  const majorCoins = ["sui", "usdc", "wusdc", "wusdt", "weth", "wbtc"];
  for (const name of majorCoins) {
    if (coinTypes[name]) {
      console.log(`  ${name.padEnd(8)} → ${coinTypes[name]}`);
    }
  }
  console.log(`  ... 외 ${Object.keys(coinTypes).length - majorCoins.length}개`);

  // 4. moveCall target 확인
  console.log("\n── Flash Loan moveCall targets ──");
  const pkg = flashLoanAddresses.protocolPkg;
  console.log(`  borrow: ${pkg}::flash_loan::borrow_flash_loan`);
  console.log(`  repay:  ${pkg}::flash_loan::repay_flash_loan`);

  // 5. 전체 결과를 JSON으로 출력
  const result = {
    fetchedAt: new Date().toISOString(),
    apiUrl: API_URL,
    flashLoanAddresses,
    coinTypes,
    moveCallTargets: {
      borrow: `${pkg}::flash_loan::borrow_flash_loan`,
      repay: `${pkg}::flash_loan::repay_flash_loan`,
    },
  };

  console.log("\n── Full JSON Result ──");
  console.log(JSON.stringify(result, null, 2));
}

main().catch(console.error);
