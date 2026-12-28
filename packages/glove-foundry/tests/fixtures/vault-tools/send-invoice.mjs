// Runs in the vault's executor, the one process that ever has the real value.
export default async ({ to, key }) => ({ sent: to, signedWith: `a key of ${key.length} characters` });
