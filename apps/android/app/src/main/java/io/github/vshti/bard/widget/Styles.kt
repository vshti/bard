package io.github.vshti.bard.widget

/** The [Style] that the listener chose for each widget, by the number Android gives it. */
class Styles(private val read: (key: String) -> String?, private val write: (key: String, value: String?) -> Unit) {
    /** Anything unknown is as nobody had chosen. */
    fun of(id: Int): Style {
        val parts = read(id.toString())?.split(' ').orEmpty()
        return Style(
            Background.entries.find { it.name == parts.getOrNull(0) } ?: Background.Cover,
            PlayButton.entries.find { it.name == parts.getOrNull(1) } ?: PlayButton.Cover,
        )
    }

    fun set(id: Int, style: Style) = write(id.toString(), "${style.background} ${style.button}")

    /** Those widgets are gone. */
    fun forget(ids: IntArray) = ids.forEach { write(it.toString(), null) }
}
