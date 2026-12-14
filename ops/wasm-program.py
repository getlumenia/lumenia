#!/usr/bin/env python3
"""Are two wasm builds of the escrow the same program? One fingerprint that ignores function order.

Why: the same LumenDrop source, compiler and CLI give other bytes of the same size on a Mac than on
the public Linux runner, and again when only Cargo.lock moves (contracts/lumen-drop/release-pins.txt).
The sha256 cannot say whether such a difference matters. This reads the module and says it: rustc
numbers the functions in another order, and a call names its target by number, so every caller's bytes
change with it.

How: every function gets a colour. An import's is its name and signature; a defined function's is its
signature, its locals and its instructions with the called numbers left out. Then, round after round,
each colour takes in the colours of the functions it calls, in order, until no round tells two
functions apart that the last one did not. Two functions with one colour do the same thing whatever
they are numbered. The fingerprint is a hash over all colours, the exports by name, and every other
section as it stands (imports, memory, globals, table, data), so one changed constant, one changed
call or one more function gives another value.

What it does not read into the fingerprint: the custom sections (the contract's spec and metadata, not
code), which are hashed one by one next to it, and the order of the functions. It knows the
instructions of wasm32v1-none, Soroban's target, and stops at any other.

Usage:
  python3 ops/wasm-program.py FILE.wasm              the fingerprint and the sections' hashes
  python3 ops/wasm-program.py A.wasm B.wasm          the same program or not (exit 0 or 1)
  python3 ops/wasm-program.py --expect HASH FILE.wasm   does FILE have this fingerprint (exit 0 or 1)
  python3 ops/wasm-program.py --selftest FILE.wasm   shuffle FILE's functions, then break it, and
                                                     see that only the second changes the fingerprint
"""
import hashlib
import random
import sys

BLOCKS = {0x02, 0x03, 0x04}
ONE_INDEX = {0x0C, 0x0D, 0x20, 0x21, 0x22, 0x23, 0x24}
PLAIN = {0x00, 0x01, 0x05, 0x0B, 0x0F, 0x1A, 0x1B} | set(range(0x45, 0xC5))
CALL, CALL_INDIRECT = 0x10, 0x11


class Unreadable(Exception):
    """The file is not a module this tool can read."""


def uleb(buf: bytes, i: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        byte = buf[i]
        i += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if not byte & 0x80:
            return value, i


def leb(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if not value:
            out.append(byte)
            return bytes(out)
        out.append(byte | 0x80)


def digest(*parts: bytes) -> bytes:
    """A hash over a list, each item with its length in front, so no two lists read alike."""
    h = hashlib.sha256()
    for part in parts:
        h.update(leb(len(part)))
        h.update(part)
    return h.digest()


def name_at(buf: bytes, i: int) -> tuple[bytes, int]:
    size, i = uleb(buf, i)
    return buf[i : i + size], i + size


def limits_end(buf: bytes, i: int) -> int:
    flag, i = uleb(buf, i)
    _, i = uleb(buf, i)
    return uleb(buf, i)[1] if flag & 1 else i


def instructions(body: bytes, i: int, types: list[bytes]) -> tuple[list[bytes], list[int]]:
    """The instructions from `i` on as pieces around each call, and the numbers those calls name."""
    pieces, calls, start = [], [], i
    while i < len(body):
        op, at = body[i], i
        i += 1
        if op in PLAIN:
            continue
        if op in BLOCKS:
            if body[i] & 0xC0 != 0x40 and body[i] != 0x40:
                raise Unreadable(f"a block type this tool does not know ({body[i]:#x})")
            i += 1
        elif op in ONE_INDEX:
            _, i = uleb(body, i)
        elif op == 0x0E:  # br_table
            count, i = uleb(body, i)
            for _ in range(count + 1):
                _, i = uleb(body, i)
        elif op == CALL:
            target, i = uleb(body, i)
            pieces.append(body[start:at])
            calls.append(target)
            start = i
        elif op == CALL_INDIRECT:
            kind, i = uleb(body, i)
            table, i = uleb(body, i)
            # by signature, not by its number in the type section
            pieces.append(body[start:at] + b"indirect" + types[kind] + leb(table))
            calls.append(-1)
            start = i
        elif 0x28 <= op <= 0x3E:  # loads and stores: alignment, offset
            _, i = uleb(body, i)
            _, i = uleb(body, i)
        elif op in (0x3F, 0x40, 0x41, 0x42):  # memory.size, memory.grow, i32.const, i64.const
            _, i = uleb(body, i)
        elif op == 0x43:
            i += 4
        elif op == 0x44:
            i += 8
        else:
            raise Unreadable(f"an instruction this tool does not know ({op:#x})")
    pieces.append(body[start:])
    return pieces, calls


def sections(wasm: bytes):
    if wasm[:8] != b"\0asm\1\0\0\0":
        raise Unreadable("not a wasm version 1 module")
    i = 8
    while i < len(wasm):
        kind = wasm[i]
        size, at = uleb(wasm, i + 1)
        yield kind, wasm[at : at + size]
        i = at + size


class Module:
    def __init__(self, wasm: bytes):
        self.types: list[bytes] = []
        self.imports: list[bytes] = []  # the imported functions' colours
        self.rest: list[bytes] = []  # every other section, as it stands
        self.custom: list[tuple[str, bytes]] = []
        self.exports: list[tuple[bytes, int, int]] = []
        self.elements: list[tuple[bytes, list[int]]] = []
        self.start: int | None = None
        signatures: list[int] = []
        bodies: list[bytes] = []
        for kind, body in sections(wasm):
            if kind == 0:
                name, i = name_at(body, 0)
                self.custom.append((name.decode(), body[i:]))
            elif kind == 1:
                self._types(body)
            elif kind == 2:
                self._imports(body)
            elif kind == 3:
                count, i = uleb(body, 0)
                for _ in range(count):
                    index, i = uleb(body, i)
                    signatures.append(index)
            elif kind == 7:
                count, i = uleb(body, 0)
                for _ in range(count):
                    name, i = name_at(body, i)
                    what = body[i]
                    index, i = uleb(body, i + 1)
                    self.exports.append((name, what, index))
            elif kind == 8:
                self.start, _ = uleb(body, 0)
            elif kind == 9:
                self._elements(body)
            elif kind == 10:
                count, i = uleb(body, 0)
                for _ in range(count):
                    size, i = uleb(body, i)
                    bodies.append(body[i : i + size])
                    i += size
            else:
                self.rest.append(bytes([kind]) + body)
        if len(bodies) != len(signatures):
            raise Unreadable("functions without a body")
        self.functions = []
        for signature, body in zip(signatures, bodies):
            groups, i = uleb(body, 0)
            for _ in range(groups):
                _, i = uleb(body, i)
                i += 1
            pieces, calls = instructions(body, i, self.types)
            self.functions.append((digest(self.types[signature], body[:i], *pieces), calls))

    def _types(self, body: bytes) -> None:
        count, i = uleb(body, 0)
        for _ in range(count):
            at = i
            i += 1
            for _ in range(2):
                size, i = uleb(body, i)
                i += size
            self.types.append(body[at:i])

    def _imports(self, body: bytes) -> None:
        count, i = uleb(body, 0)
        for _ in range(count):
            module, i = name_at(body, i)
            name, i = name_at(body, i)
            kind, at = body[i], i
            i += 1
            if kind == 0:
                index, i = uleb(body, i)
                self.imports.append(digest(b"import", module, name, self.types[index]))
                continue
            i = limits_end(body, i + 1) if kind == 1 else limits_end(body, i) if kind == 2 else i + 2
            self.rest.append(digest(b"import", module, name, body[at:i]))

    def _elements(self, body: bytes) -> None:
        count, i = uleb(body, 0)
        for _ in range(count):
            table, i = uleb(body, i)
            at = i
            if table != 0 or body[i] != 0x41:
                raise Unreadable("a table segment this tool does not know")
            _, i = uleb(body, i + 1)
            if body[i] != 0x0B:
                raise Unreadable("a table segment this tool does not know")
            offset = body[at:i]
            size, i = uleb(body, i + 1)
            members = []
            for _ in range(size):
                index, i = uleb(body, i)
                members.append(index)
            self.elements.append((offset, members))

    def colours(self) -> list[bytes]:
        """One colour a function, imports first, as the module numbers them."""
        colours = self.imports + [code for code, _ in self.functions]
        known = len(set(colours))
        while True:
            colours = self.imports + [
                digest(colours[len(self.imports) + n], *(b"" if c < 0 else colours[c] for c in calls))
                for n, (_, calls) in enumerate(self.functions)
            ]
            if len(set(colours)) == known:
                return colours
            known = len(set(colours))

    def fingerprint(self) -> str:
        colours = self.colours()
        return digest(
            b"functions", *sorted(colours),
            b"exports", *(digest(n, bytes([k]), colours[x] if k == 0 else leb(x)) for n, k, x in sorted(self.exports)),
            b"start", b"" if self.start is None else colours[self.start],
            b"table", *(digest(offset, *(colours[m] for m in members)) for offset, members in self.elements),
            b"rest", *self.rest,
        ).hex()


def shuffled(wasm: bytes, seed: int) -> bytes:
    """The same module with its functions renumbered at random: what another build machine does."""
    module, out = Module(wasm), bytearray(wasm[:8])
    first, count = len(module.imports), len(module.functions)
    order = list(range(count))
    random.Random(seed).shuffle(order)
    moved = {first + old: first + new for new, old in enumerate(order)}
    number = lambda index: moved.get(index, index)  # noqa: E731
    for kind, body in sections(wasm):
        if kind == 3:
            size, i = uleb(body, 0)
            signatures = []
            for _ in range(size):
                index, i = uleb(body, i)
                signatures.append(index)
            body = leb(size) + b"".join(leb(signatures[old]) for old in order)
        elif kind == 7:
            body = leb(len(module.exports)) + b"".join(
                leb(len(n)) + n + bytes([k]) + leb(number(x) if k == 0 else x) for n, k, x in module.exports)
        elif kind == 9:
            body = leb(len(module.elements)) + b"".join(
                b"\0" + offset + b"\x0b" + leb(len(members)) + b"".join(leb(number(m)) for m in members)
                for offset, members in module.elements)
        elif kind == 10:
            size, i = uleb(body, 0)
            bodies = []
            for _ in range(size):
                length, i = uleb(body, i)
                bodies.append(renumbered(body[i : i + length], number))
                i += length
            body = leb(size) + b"".join(leb(len(bodies[old])) + bodies[old] for old in order)
        out += bytes([kind]) + leb(len(body)) + body
    return bytes(out)


def renumbered(body: bytes, number) -> bytes:
    groups, i = uleb(body, 0)
    for _ in range(groups):
        _, i = uleb(body, i)
        i += 1
    # calls are found by reading the code, so a constant that looks like one is left alone
    pieces, calls, out = *instructions(body, i, [b""] * 4096), bytearray(body[:i])
    if -1 in calls:
        raise Unreadable("the self-test does not rewrite call_indirect")
    for n, piece in enumerate(pieces):
        out += piece
        if n < len(calls):
            out += bytes([CALL]) + leb(number(calls[n]))
    return bytes(out)


def selftest(wasm: bytes) -> bool:
    want, module, checks = Module(wasm).fingerprint(), Module(wasm), []
    for seed in range(1, 6):
        other = shuffled(wasm, seed)
        checks.append((f"shuffled, seed {seed}: other bytes, the same program", other != wasm and Module(other).fingerprint() == want))
    code = next(body for kind, body in sections(wasm) if kind == 10)
    # one byte at a time: wherever the module still reads, the fingerprint has to move
    rng, start, tried, caught = random.Random(7), wasm.index(code), 0, 0
    while tried < 300:
        at = start + rng.randrange(8, len(code))
        broken = wasm[:at] + bytes([wasm[at] ^ (1 << rng.randrange(7))]) + wasm[at + 1 :]
        try:
            caught += Module(broken).fingerprint() != want
        except (Unreadable, IndexError):
            continue
        tried += 1
    checks.append((f"one bit changed in the code: {caught} of {tried} give another fingerprint", caught == tried))
    names = [n for n, k, _ in module.exports if k == 0]
    a, b = names[0], next(n for n in names[1:] if len(n) == len(names[0])) if any(len(n) == len(names[0]) for n in names[1:]) else names[0]
    if a != b:
        swapped = wasm.replace(leb(len(a)) + a, b"\xff" * (len(a) + 1), 1).replace(leb(len(b)) + b, leb(len(a)) + a, 1).replace(b"\xff" * (len(a) + 1), leb(len(b)) + b, 1)
        checks.append((f"{a.decode()} and {b.decode()} exchanged in the exports: another fingerprint", Module(swapped).fingerprint() != want))
    for text, ok in checks:
        print(("  ok    " if ok else "  FAIL  ") + text)
    return all(ok for _, ok in checks)


def show(path: str, wasm: bytes) -> str:
    module = Module(wasm)
    fingerprint = module.fingerprint()
    print(f"{path}\n  sha256   {hashlib.sha256(wasm).hexdigest()}  {len(wasm):,} bytes")
    print(f"  program  {fingerprint}  {len(module.functions)} functions in any order")
    for name, body in module.custom:
        print(f"  {name:20} {hashlib.sha256(body).hexdigest()[:16]}...  {len(body):,} bytes")
    return fingerprint


def main() -> int:
    arguments = sys.argv[1:]
    try:
        if len(arguments) == 2 and arguments[0] == "--selftest":
            return 0 if selftest(open(arguments[1], "rb").read()) else 1
        if len(arguments) == 3 and arguments[0] == "--expect":
            got = show(arguments[2], open(arguments[2], "rb").read())
            print("the expected program" if got == arguments[1] else f"NOT the expected program, which is {arguments[1] or 'not named'}")
            return 0 if got == arguments[1] else 1
        if not 1 <= len(arguments) <= 2 or arguments[0].startswith("-"):
            raise SystemExit(__doc__)
        files = [open(path, "rb").read() for path in arguments]
        prints = [show(path, wasm) for path, wasm in zip(arguments, files)]
    except Unreadable as reason:
        raise SystemExit(f"cannot read this module: {reason}")
    if len(files) == 1:
        return 0
    if files[0] == files[1]:
        print("the same file")
    elif prints[0] == prints[1]:
        print("the same program: every function does the same, in another order")
    else:
        print("NOT the same program")
    customs = [Module(wasm).custom for wasm in files]
    for name in sorted({name for custom in customs for name, _ in custom}):
        if len({tuple(body for n, body in custom if n == name) for custom in customs}) > 1:
            print(f"the section {name} differs")
    return 0 if prints[0] == prints[1] else 1


if __name__ == "__main__":
    sys.exit(main())
