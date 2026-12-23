if (!("process" in globalThis)) {
  Object.assign(globalThis, { process: { env: {}, emit: () => false } });
}
