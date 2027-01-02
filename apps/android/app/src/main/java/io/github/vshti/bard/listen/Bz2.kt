package io.github.vshti.bard.listen

import java.io.IOException
import java.io.InputStream

private const val BLOCK = 0x314159265359L
private const val END = 0x177245385090L
private const val GROUP = 50
private const val LONGEST_CODE = 20

/**
 * Unpacks bzip2, which Android and Java can't: the model that listens comes that way. Only for a file whose sum is known
 * to be right: of the sums inside the format it makes no use.
 */
class Bz2(private val from: InputStream) : InputStream() {
    private val piece = ByteArray(1 shl 16)
    private var at = 0
    private var filled = 0
    private var bits = 0L
    private var held = 0

    /** For each place in the block, the byte there and where the next one is. */
    private val next: IntArray
    private var left = 0
    private var place = 0
    private var last = -1
    private var same = 0
    private var repeat = 0
    private var over = false

    init {
        if (take(24) != 0x425A68L) broken() // "BZh"
        next = IntArray((take(8).toInt() - '0'.code).also { if (it !in 1..9) broken() } * 100_000)
    }

    private fun broken(): Nothing = throw IOException("no bzip2")

    private fun take(n: Int): Long {
        while (held < n) {
            if (at == filled) {
                filled = from.read(piece)
                at = 0
                if (filled <= 0) broken()
            }
            bits = (bits shl 8) or (piece[at++].toLong() and 0xff)
            held += 8
        }
        held -= n
        return (bits ushr held) and ((1L shl n) - 1)
    }
    private fun bit() = take(1) == 1L

    /** The codes of one table: how long the longest of each length is, and the symbols in their order. */
    private class Codes(lengths: IntArray) {
        val limit = IntArray(LONGEST_CODE + 2) { -1 }
        val base = IntArray(LONGEST_CODE + 2)
        val symbols = IntArray(lengths.size)
        init {
            var code = 0
            var count = 0
            for (length in 1..LONGEST_CODE) {
                base[length] = count - code
                for (s in lengths.indices) if (lengths[s] == length) { symbols[count++] = s; code++ }
                limit[length] = code - 1
                code = code shl 1
            }
        }
    }
    private fun symbol(codes: Codes): Int {
        // All at once, as most of the time goes into this. At the very end there are fewer: then one by one.
        while (held < LONGEST_CODE && at < filled) {
            bits = (bits shl 8) or (piece[at++].toLong() and 0xff)
            held += 8
        }
        var code = 0
        if (held >= LONGEST_CODE) {
            val some = (bits ushr (held - LONGEST_CODE)).toInt() and ((1 shl LONGEST_CODE) - 1)
            for (length in 1..LONGEST_CODE) {
                code = some ushr (LONGEST_CODE - length)
                if (code <= codes.limit[length]) {
                    held -= length
                    return codes.symbols.getOrElse(code + codes.base[length]) { broken() }
                }
            }
            broken()
        }
        for (length in 1..LONGEST_CODE) {
            code = (code shl 1) or take(1).toInt()
            if (code <= codes.limit[length]) return codes.symbols.getOrElse(code + codes.base[length]) { broken() }
        }
        broken()
    }

    /** False: that was the last one. */
    private fun block(): Boolean {
        val mark = take(48)
        if (mark == END) return false
        if (mark != BLOCK) broken()
        take(32)
        if (bit()) broken() // from before 1997
        val first = take(24).toInt()
        val used = take(16).toInt()
        val bytes = ArrayList<Int>()
        for (i in 0 until 16) if (used shr (15 - i) and 1 == 1) {
            val some = take(16).toInt()
            for (j in 0 until 16) if (some shr (15 - j) and 1 == 1) bytes += i * 16 + j
        }
        if (bytes.isEmpty()) broken()
        val tables = take(3).toInt()
        val groups = take(15).toInt()
        if (tables !in 2..6 || groups == 0) broken()
        val order = IntArray(tables) { it }
        val chosen = IntArray(groups) {
            var n = 0
            while (bit()) if (++n >= tables) broken()
            val table = order[n]
            for (k in n downTo 1) order[k] = order[k - 1]
            order[0] = table
            table
        }
        val end = bytes.size + 1
        val codes = List(tables) {
            var length = take(5).toInt()
            Codes(IntArray(end + 1) {
                while (bit()) length += if (bit()) -1 else 1
                if (length !in 1..LONGEST_CODE) broken()
                length
            })
        }
        val front = bytes.toIntArray()
        val counts = IntArray(256)
        var count = 0
        var group = 0
        var inGroup = 0
        var run = 0
        var weight = 1
        while (true) {
            if (inGroup == GROUP) { group++; inGroup = 0 }
            inGroup++
            val s = symbol(codes[chosen.getOrElse(group) { broken() }])
            if (s <= 1) {
                if (weight > next.size) broken()
                run += weight shl s
                weight = weight shl 1
                continue
            }
            if (run > 0) {
                if (count + run > next.size) broken()
                next.fill(front[0], count, count + run)
                counts[front[0]] += run
                count += run
                run = 0
                weight = 1
            }
            if (s == end) break
            val byte = front[s - 1]
            front.copyInto(front, 1, 0, s - 1)
            front[0] = byte
            if (count == next.size) broken()
            next[count++] = byte
            counts[byte]++
        }
        if (first >= count) broken()
        var sum = 0
        for (i in counts.indices) sum += counts[i].also { counts[i] = sum }
        for (i in 0 until count) {
            val to = counts[next[i] and 0xff]++
            next[to] = next[to] or (i shl 8)
        }
        place = next[first] ushr 8
        left = count
        same = 0
        last = -1
        return true
    }

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
    }

    override fun read(to: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        var n = 0
        while (n < length) {
            if (repeat > 0) {
                val some = minOf(repeat, length - n)
                to.fill(last.toByte(), offset + n, offset + n + some)
                repeat -= some
                n += some
                continue
            }
            if (left == 0) {
                if (over || !block()) { over = true; break }
                continue
            }
            val entry = next[place]
            place = entry ushr 8
            left--
            val byte = entry and 0xff
            if (same == 4) {
                // After four of a kind comes how many more there are.
                repeat = byte
                same = 0
                continue
            }
            same = if (byte == last) same + 1 else 1
            last = byte
            to[offset + n++] = byte.toByte()
        }
        return if (n == 0) -1 else n
    }

    override fun close() = from.close()
}
