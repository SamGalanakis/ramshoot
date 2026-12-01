# Ramshoot Wave 1 — Headless 254-Bot Match Server Benchmark (`BENCH-254.md`)

**Date:** 2026-12-02  
**Host:** Linux x86-64, AMD Ryzen 9 5950X (16 cores / 32 threads)  
**Toolchain:** Hirsel `cf926211` (`compiler 72ba190d...`), `--release` (LLVM backend)  
**Benchmark Package:** `bench_254` (`ramshoot.ai/bench_254`) over pure-Hirsel `sim` (`ramshoot.ai/sim`)

---

## 1. Workload Description

Every simulated tick executes the full Wave 1 deterministic server workload strictly inside Hirsel `bound bytes 0 { ... }` (zero heap allocations permitted):
- **254 active bots** (`Columns[PlayerRow]` SoA) running deterministic steering/aim AI and axis-separated swept-capsule movement/step-up against 32 destructible `32³` voxel chunks (`128 × 64 × 128` arena with dual OR-mip + `A1` AND-mip pyramids).
- **Up to 2,500 concurrent ballistic projectiles** (`Columns[ProjectileRow]` SoA) stepped with hierarchical Amanatides-Woo OR-mip DDA raycasts against voxels + enemy capsule hit detection + respawning.
- **Deterministic 12-byte voxel carves** (`VoxelCarveCmd`, `bytes[VoxelCarveCmd] == 12`) updating `L0`, `L1`/`L2` OR-mip, and `A1` AND-mip on explosive impacts and periodic structural blasts.
- **16 vehicles / detached islands** (`Columns[SoftBodyRow]`) simulated by the **`A4` Soft Step** velocity-level compliant solver (4 substeps, position-delta integration, Coulomb friction).
- **254 client snapshot packets per tick** encoded with **`A7` `(symbol, model)` `bitpack`** and **`P3` 16-enemy per-tick duel set + fixed-point Q8 priority accumulator** strictly under the `≤ 1,200 B` UDP MTU ceiling.

Three threading topologies are measured identically at **60 Hz (300 ticks = 5 s)** and **120 Hz (600 ticks = 5 s)**:
1. **`1-unit`**: Simulation + all 254 client snapshot encodings sequentially in one unit.
2. **`4-shard`**: Sim unit publishes `Latest[SnapshotFrame]` (intra-unit) + zero-copy `Shared[SnapshotFrame]` across **4 persistent encoder units** (`task.spawn_unit` + `conn.new`), each encoding a disjoint slice of 63–64 viewers under `bound bytes 0`.
3. **`8-shard`**: Same zero-copy `Shared[SnapshotFrame]` fan-out across **8 persistent encoder units** (31–32 viewers each).

---

## 2. Real Measured Tick Latencies (`ms`) & Zero-Alloc Results

### 60 Hz Match (`16.67 ms` tick budget, 300 ticks = 76,200 packets encoded)

| Topology | Sim p50 (ms) | Sim p95 (ms) | Sim p99 (ms) | Sim max (ms) | **Total p50 (ms)** | **Total p95 (ms)** | **Total p99 (ms)** | **Total max (ms)** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 0.134 | 0.156 | 0.169 | 0.212 | **6.323** | **7.030** | **8.295** | **10.839** | **0** |
| **4-shard** | 0.145 | 0.210 | 0.231 | 0.250 | **1.914** | **3.114** | **3.239** | **3.499** | **0** |
| **8-shard** | 0.130 | 0.204 | 0.223 | 0.240 | **1.600** | **1.899** | **2.667** | **3.774** | **0** |

- Activity totals (60 Hz / 300 ticks): `15,020` shots fired, `162` player hits, `242` deterministic 12-byte voxel carves.
- Packet parity checksum across 1-unit, 4-shard, and 8-shard: **`0xeff7ccc1dd0c54db` (bit-identical)**.

### 120 Hz Match (`8.33 ms` tick budget, 600 ticks = 152,400 packets encoded)

| Topology | Sim p50 (ms) | Sim p95 (ms) | Sim p99 (ms) | Sim max (ms) | **Total p50 (ms)** | **Total p95 (ms)** | **Total p99 (ms)** | **Total max (ms)** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 0.215 | 0.291 | 0.326 | 0.375 | **6.745** | **9.452** | **10.745** | **12.213** | **0** |
| **4-shard** | 0.249 | 0.340 | 0.386 | 0.606 | **2.931** | **3.559** | **4.310** | **5.884** | **0** |
| **8-shard** | 0.271 | 0.343 | 0.423 | 0.839 | **1.940** | **3.059** | **4.028** | **5.010** | **0** |

- Activity totals (120 Hz / 600 ticks): `29,834` shots fired, `611` player hits, `415` deterministic 12-byte voxel carves.
- Packet parity checksum across 1-unit, 4-shard, and 8-shard: **`0xe0ac171a0a00c3d3` (bit-identical)**.

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,077 / 1,077 / 1,077 B` | `1,077 / 1,077 / 1,077 B` | `≤ 1,200 B` | **PASS** (123 B headroom for Ch 0/1) |
| **Entities Packed / Packet** | **81** (1 own + **16 duel** + 64 accum) | **81** (1 own + **16 duel** + 64 accum) | `≥ 45` target | **PASS** (1.8× target density) |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** (every tick) | **16 / 16** (every tick) | `16` every tick | **PASS** |
| **Worst-Case Entity Age (All 64,262 Pairs)** | **21 ticks** (`350 ms`) | **20 ticks** (`167 ms`) | `≤ 30 ticks` | **PASS** (zero starvation) |
| **Steady Downlink @ 60 Hz** | `64.6 KB/s` (`517 kbit/s`) | *(paced by 72 KB/s bucket)* | `≤ 72 KB/s` (`576 kbit/s`) | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals (`0 B`)** | **`0` refusals (`0 B`)** | `0 B` | **PASS** |

---

## 4. Key Architectural Takeaways (Prototype Step 1 & Step 2)

1. **Simulation kernel is blazingly fast:** Full 254-bot physics + 2,500-projectile hierarchical DDA + voxel carves + `A4` Soft Step takes only **`0.134–0.215 ms` p50 (`0.169–0.326 ms` p99)** — under **4%** of a 120 Hz tick!
2. **Sharded encoder units unlock 120 Hz effortlessly:** Encoding 254 clients' `O(254)` priority/duel-set bitpacks sequentially on 1 unit hits `10.745 ms` p99 (exceeding the `8.33 ms` 120 Hz budget). Sharding across 4–8 Hirsel units via zero-copy `Shared[SnapshotFrame]` + `task.spawn_unit` drops total tick p99 to **`4.310 ms` (4-shard) / `4.028 ms` (8-shard)** — less than half of the 120 Hz budget, with **bit-identical packet output** and **zero allocations** inside every encoder worker!
3. **Cross-Target Determinism Gate (`determinism`, Fable Prototype Step 2):**
   - Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 bots, 5,907 shots, 32 hits, 97 carves, 1,750 voxels carved, `A3` air-connectivity refreshes, 16-viewer `P3` packet stream):
   - `state_sha256    = 280e3cb7be76bc628cde3bc877393da24103cab388e03a2949e314c124bdf640`
   - `packet_sha256   = ad0f9327ded8cd3700d08c49652658f15f95f6832eb9304d04120b24dc53793f`
   - `combined_sha256 = 67cc73d260e3271f5449d43820580d951158987b0c05c7c42e76e8f200aeeca6`
   - Verified byte-identical between Cranelift dev (`hirsel test`) and LLVM `--release` builds, pinned in `determinism/determinism_laws.hirsel` for x86-64 Linux ↔ ARM64 macOS CI verification.
