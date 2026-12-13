globalThis.fetch = async () => {
  throw new Error("Network fetch is disabled for this init fixture.");
};
