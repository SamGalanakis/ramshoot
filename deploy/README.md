# Ramshoot on Fly.io

Run `./deploy/deploy.sh` from the checkout to build the locked Linux release,
deploy one match Machine in Frankfurt, and upsert the DNS-only Cloudflare
records. The script uses the pinned Ramshoot toolchain, an authenticated Fly
CLI in the `personal` organization, and `~/.config/hirsel/cloudflare.env`.
The Fly entrypoint requests 212,992-byte UDP socket buffers, the read and
write limit on this Machine's kernel.

The client or lobby must call `GET https://ramshoot.hirsel.ai/status.json` before
connecting to `ramshoot.hirsel.ai:27015` over UDP. Fly Proxy can wake a stopped
Machine on HTTPS, and raw UDP cannot wake it. The status response gives the
public endpoint and the live human and bot counts.

The server exits successfully after 600 seconds without player traffic or
public health and status requests, once no human is connected. If a client
vanishes without disconnecting, the server releases its slot after 30 seconds
without authenticated UDP. Fly restarts the Machine on failure. Its periodic
`/readyz` check leaves the idle timer alone. A stopped Machine still retains
its dedicated IPv4 allocation.
