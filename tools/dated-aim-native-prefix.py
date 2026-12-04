#!/usr/bin/env python3
"""Install the pinned Darwin compiler and runtime for the native Ramshoot laws."""

from pathlib import Path
import subprocess
import sys

prefix, work, archives = map(Path, sys.argv[1:])
root = Path.cwd()
sys.path.insert(0, str(root / 'tools/toolchain-dist'))
import darwin_host
import hcfg
from toolchain_programs import pack_into
from product import load, prebuilt_runtimes, runtime_slots

host = darwin_host.TARGET
darwin_host.require_host()
archives = prebuilt_runtimes(archives, runtime_slots(load(), host))
work.mkdir()
llvm = work / 'llvm'
darwin_host.run([sys.executable, root / 'tools/buck2/bootstrap_llvm.py', '--output', llvm], cwd=root)
env = darwin_host.cargo_env(work, llvm)
darwin_host.run(['cargo', 'rustc', '--locked', '--profile', 'dist', '-p', 'hirsel-cli-bin',
                 '--bin', 'hirsel', '--', '-C', 'link-arg=-Wl,-dead_strip_dylibs'], cwd=root, env=env)
darwin_host.run(['cargo', 'build', '--locked', '--profile', 'dist', '--target', host,
                 '--jobs', '8', '-p', 'hirsel-exec-helper', '--bin', 'hirsel-exec-helper'], cwd=root, env=env)
helper = work / 'target' / host / 'dist' / 'hirsel-exec-helper'
subprocess.run(['/usr/bin/codesign', '--force', '--sign', '-', helper], check=True)
kit = darwin_host.link_kit_tree(work)
compiler = work / 'target/dist/hirsel'
scratch = work / 'install'
scratch.mkdir()
install = dict(env, TMPDIR=str(scratch), XDG_CACHE_HOME=str(scratch / 'cache'),
               XDG_STATE_HOME=str(scratch / 'state'), HIRSEL_JOBS='2')
darwin_host.run([compiler, 'core-product', '--install', prefix], cwd=root, env=install)
darwin_host.run([compiler, 'std-product', '--install', prefix,
                 *[value for slot, path in archives.items() for value in (f'--{slot}', path)],
                 '--target', host, '--link-kit', kit, '--exec-helper', helper], cwd=root, env=install)
native_tools = root / 'tools/native-toolchain'
darwin_host.darwin_foreign.install(prefix / 'libexec/hirsel/darwin-foreign', kit,
                                  native_tools / 'llvm-23.lock', native_tools / 'darwin', host)

sources = root / 'core/programs'
names = hcfg.read(sources / 'toolchain-packages.hcfg', 'toolchain_v1.Packages',
                  prefix / 'hirsel')['packages']
pack_into(prefix, sources, prefix / 'core-packages', scratch / 'packs', names)
