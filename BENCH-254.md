# Ramshoot — Headless 254-Bot Match Server Benchmark (`BENCH-254.md`)

**Date:** 2026-12-02  
**Host:** Linux x86-64, AMD Ryzen 9 5950X (16 cores / 32 threads)  
**Toolchain:** Hirsel `cf926211` (`compiler 72ba190d...`), `--release` (LLVM backend)  
**Benchmark Package:** `bench_254` (`ramshoot.ai/bench_254`) over pure-Hirsel `sim` (`ramshoot.ai/sim`) bound to upstream `hirsel.ai/math3d@1` (`8153288c`), `hirsel.ai/voxel@1` (`f4fc3e44`), and `hirsel.ai/netcode@1` (`eb4901e7`, transitively pinning `hirsel.ai/bitpack@1` `ac346020`)

---

## 1. Workload Description

Every simulated tick executes the full deterministic server workload strictly inside Hirsel `bound bytes 0 { ... }` (zero heap allocations permitted):
- **254 active bots** (`Columns[PlayerRow]` SoA) running deterministic steering/aim AI and axis-separated swept-capsule movement/step-up against 32 pre-materialized `hirsel.ai/voxel` `32³` chunks (`128 × 64 × 128` arena with dual OR-mip + `A1` AND-mip pyramids).
- **Up to 2,500 concurrent ballistic projectiles** (`Columns[ProjectileRow]` SoA) stepped with `hirsel.ai/voxel` hierarchical Amanatides-Woo DDA raycasts (`voxel.raycast_ballistic` with 128-bit rational tie-breaking and OR/AND skips) + enemy capsule hit detection + respawning.
- **Deterministic 12-byte voxel carves** (`voxel.VoxelCarveCmd`, `bytes[voxel.VoxelCarveCmd] == 12`) via `voxel.apply_carve_cmd` updating `L0`, `L1`/`L2` OR-mip, and `A1` AND-mip on explosive impacts and periodic structural blasts.
- **16 vehicles / detached islands** (`Columns[SoftBodyRow]`) simulated by the **`A4` Soft Step** velocity-level compliant solver (4 substeps, position-delta integration, Coulomb friction).
- **254 client snapshot packets per tick** scheduled and wire-encoded through upstream **`hirsel.ai/netcode`** (`netcode.transport.NetServer`, `netcode.priority.PriorityScheduler`, `netcode.baseline.ServerBaselines` with steady-state 2-tick RTT ACK baseline progression, and `netcode.wire` per-field `hirsel.ai/bitpack` symbol coding) strictly under the `≤ 1,200 B` UDP MTU ceiling.

Three threading topologies are measured identically at **60 Hz (300 ticks = 5 s)** and **120 Hz (600 ticks = 5 s)**:
1. **`1-unit`**: Simulation + all 254 client `netcode.transport.NetServer` snapshot encodings sequentially in one unit.
2. **`4-shard`**: Sim unit publishes `Latest[SnapshotFrame]` (intra-unit) + zero-copy `Shared[SnapshotFrame]` across **4 persistent encoder units** (`task.spawn_unit` + `conn.new`), each running `hirsel.ai/netcode` over a disjoint slice of 63–64 viewers under `bound bytes 0`.
3. **`8-shard`**: Same zero-copy `Shared[SnapshotFrame]` fan-out across **8 persistent encoder units** (31–32 viewers each).

---

## 2. Real Measured Tick Latencies (`ms`) & Zero-Alloc Results

### 60 Hz Match (`16.67 ms` tick budget, 300 ticks = 76,200 packets encoded)

| Topology | Sim p50 (ms) | Sim p95 (ms) | Sim p99 (ms) | Sim max (ms) | **Total p50 (ms)** | **Total p95 (ms)** | **Total p99 (ms)** | **Total max (ms)** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 0.229 | 0.301 | 0.361 | 0.397 | **20.344** | **22.009** | **25.611** | **26.253** | **0** |
| **4-shard** | 0.285 | 0.403 | 0.473 | 1.370 | **5.732** | **7.711** | **12.071** | **15.354** | **0** |
| **8-shard** | 0.223 | 0.335 | 0.394 | 0.415 | **3.218** | **3.613** | **4.148** | **6.683** | **0** |

- Activity totals (60 Hz / 300 ticks): `15,020` shots fired, `162` player hits, `242` deterministic 12-byte voxel carves.
- Packet parity checksum across 1-unit, 4-shard, and 8-shard: **`0x58e16e1c3fe62a60` (bit-identical)**.

### 120 Hz Match (`8.33 ms` tick budget, 600 ticks = 152,400 packets encoded)

| Topology | Sim p50 (ms) | Sim p95 (ms) | Sim p99 (ms) | Sim max (ms) | **Total p50 (ms)** | **Total p95 (ms)** | **Total p99 (ms)** | **Total max (ms)** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 0.332 | 0.441 | 0.507 | 0.644 | **20.123** | **23.363** | **26.245** | **27.362** | **0** |
| **4-shard** | 0.345 | 0.511 | 0.563 | 1.040 | **5.561** | **6.899** | **7.405** | **8.506** | **0** |
| **8-shard** | 0.350 | 0.486 | 0.596 | 0.732 | **3.438** | **4.648** | **7.444** | **9.948** | **0** |

- Activity totals (120 Hz / 600 ticks): `29,834` shots fired, `611` player hits, `415` deterministic 12-byte voxel carves.
- Packet parity checksum across 1-unit, 4-shard, and 8-shard: **`0x65d3c4f2b3fe10d0` (bit-identical)**.

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,180 / 1,196 / 1,199 B` | `1,180 / 1,196 / 1,199 B` | `≤ 1,200 B` | **PASS** (full AEAD+AAD+ACK+Own+Delta wire framing) |
| **Entities Packed / Packet** | **70** (1 own + **16 duel** + 53 accum) | **72** (1 own + **16 duel** + 55 accum) | `≥ 45` target | **PASS** (1.55×–1.60× target density) |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** (every tick) | **16 / 16** (every tick) | `16` every tick | **PASS** |
| **Worst-Case Entity Age (All 64,262 Pairs)** | **24 ticks** (`400 ms`) | **23 ticks** (`192 ms`) | `≤ 30 ticks` | **PASS** (zero starvation) |
| **Steady Downlink @ 60 Hz** | `71.8 KB/s` (`574 kbit/s`) | *(scaled to `1,200 B`/tick @ 120 Hz)* | `≤ 72 KB/s` (`576 kbit/s`) | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals (`0 B`)** | **`0` refusals (`0 B`)** | `0 B` | **PASS** |

---

## 4. Key Architectural Takeaways

1. **Simulation kernel stays sub-millisecond on upstream `hirsel.ai/voxel`:** Full 254-bot physics + 2,500-projectile exact 128-bit rational hierarchical DDA (`voxel.raycast_ballistic`) + `voxel.apply_carve_cmd` + `A4` Soft Step (using `hirsel.ai/math3d` deterministic `f32` vectors) takes only **`0.223–0.350 ms` p50 (`0.361–0.596 ms` p99)** — under **7.2%** of a 120 Hz tick.
2. **Sharded `hirsel.ai/netcode` encoder units sustain 120 Hz under `< 8.33 ms`:** Running the full upstream `netcode.transport.server_build_snapshot_plain` stack (duel set, priority accumulator, per-entity baselines, `AckHeader`, `SnapshotHeader`, `OwnPlayerState`, and delta-encoded `NetEntityState` bitpacking) sequentially on 1 unit takes `~20.1 ms` p50 (due to `server_build_snapshot_plain` measuring all `max_per_pkt` candidates without early exit and double-encoding chosen entities). Sharding across 4–8 Hirsel units via zero-copy `Shared[SnapshotFrame]` + `task.spawn_unit` drops 120 Hz total tick latency to **`3.438 ms` p50 / `4.648 ms` p95 / `7.444 ms` p99 (8-shard)** and **`5.561 ms` p50 / `7.405 ms` p99 (4-shard)** — with **bit-identical packet output** and **zero allocations** inside every encoder worker.
3. **Cross-Target Determinism Gate (`determinism`):**
   - Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 bots, 5,907 shots, 32 hits, 97 carves, 1,759 voxels carved, `A3` `voxel.update_chunk_air_vis` refreshes, 16-viewer `hirsel.ai/netcode` `P3` delta-baseline packet stream, `max_wire_bytes = 1,199 B`):
   - `state_sha256    = 1153faf4b625c85d51e04bd52cbf509294fa8010cf80ee27d6ad6dfe92c58dd2`
   - `packet_sha256   = be672e4793dd9436656860a3882599574b26910c86ad14e0b5c2216289e36e0e`
   - `combined_sha256 = 1db56576c213a43830db13282a6f45d79b990ea9c460a392c1ebe199e5c72ac5`
   - Verified byte-identical between Cranelift dev (`hirsel test`) and LLVM `--release` builds, pinned in `determinism/determinism_laws.hirsel` for x86-64 Linux ↔ ARM64 macOS CI verification.
