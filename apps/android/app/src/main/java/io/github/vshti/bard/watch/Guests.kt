package io.github.vshti.bard.watch

import io.github.vshti.bard.keep.Clock

/** Four digits that the watch shows, and then what nobody can guess. */
private val SECRET = Regex("[0-9]{4}[0-9a-f]{24}")

/** A watch that no longer asks is not offered any more. */
private const val ASKS_MS = 30_000L

private const val MOST = 5

/**
 * Which watches may ask. Any app on this phone can reach [Desk], so a watch is let in by the listener, who sees the same
 * four digits on it and in Bard. On the player's thread.
 */
class Guests(private val clock: Clock, load: () -> Set<String>, private val save: (Set<String>) -> Unit) {
    private val allowed = load().filterTo(LinkedHashSet()) { SECRET.matches(it) }
    private var asking: String? = null
    private var askedAtMs = 0L

    val count: Int get() = allowed.size

    /** What the watch shows that waits to be let in. */
    val code: String?
        get() = asking?.takeIf { clock.elapsedMs() - askedAtMs < ASKS_MS }?.let(::codeOf)

    fun isAllowed(secret: String?): Boolean = secret != null && secret in allowed

    /** Another one doesn't take the place of the one that waits: what the listener allows is what they saw. */
    fun asks(secret: String?): String? {
        if (secret == null || !SECRET.matches(secret)) return null
        if (code == null || asking == secret) {
            asking = secret
            askedAtMs = clock.elapsedMs()
        }
        return codeOf(secret)
    }

    /** False when it is not the one that waits any more. */
    fun allow(code: String): Boolean {
        val secret = asking?.takeIf { this.code == code } ?: return false
        asking = null
        allowed += secret
        while (allowed.size > MOST) allowed.remove(allowed.first())
        save(allowed.toSet())
        return true
    }

    fun forgetAll() {
        allowed.clear()
        asking = null
        save(emptySet())
    }

    private fun codeOf(secret: String) = secret.take(4)
}
