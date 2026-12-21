/**
 * For lib/lookalike.selftest.ts, imported before everything else there: lib/network.ts reads these once,
 * when it loads. The deployment then serves both networks, so the test can switch the device's network
 * under a read, as another tab can. Test values; the device stays on practice money until the test says so.
 */
process.env.NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET = "CTESTMAINNETCONTRACTFORTHESELFTESTONLY";
process.env.NEXT_PUBLIC_SPONSOR_URL_MAINNET = "https://sponsor-mainnet.lookalike.test";
delete process.env.NEXT_PUBLIC_STELLAR_NETWORK;
