const MEMORY_UNITS = {
    B: 1,
    kB: 1_000,
    MB: 1_000_000,
    GB: 1_000_000_000,
    KiB: 1_024,
    MiB: 1_024 ** 2,
    GiB: 1_024 ** 3,
};

export function checkResourceSamples(output, consecutiveHighCpu) {
    const observed = new Set();
    for (const line of output.trim().split(/\r?\n/)) {
        const [name, cpuText, memoryText] = line.split(",");
        const service = ["app", "postgres", "k6"].find((item) =>
            name?.startsWith(`autobusua-performance-${item}-`),
        );
        if (!service) throw new Error(`Unexpected Docker stats container: ${name}`);

        const cpu = /^(\d+(?:\.\d+)?)%$/.exec(cpuText);
        const memory = /^(\d+(?:\.\d+)?)(B|kB|MB|GB|KiB|MiB|GiB)\s*\//.exec(memoryText);
        if (!cpu || !memory) throw new Error(`Invalid Docker stats sample for ${service}`);
        const bytes = Number(memory[1]) * MEMORY_UNITS[memory[2]];
        if (bytes > 512 * 1_024 ** 2) {
            throw new Error(`${service} exceeded the 512 MiB safety limit`);
        }
        const highCpuSamples =
            Number(cpu[1]) > 100 ? (consecutiveHighCpu.get(service) ?? 0) + 1 : 0;
        consecutiveHighCpu.set(service, highCpuSamples);
        if (highCpuSamples >= 3) {
            throw new Error(`${service} exceeded 100% CPU for three consecutive samples`);
        }
        observed.add(service);
    }
    if (!observed.has("app") || !observed.has("postgres")) {
        throw new Error("Docker stats is missing the app or PostgreSQL container");
    }
}
