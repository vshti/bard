package io.github.vshti.bard.widget

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RadioGroup
import io.github.vshti.bard.R
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.sharedPainter
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch

/** From a long press on the widget; before Android 12 also when it is placed. Nothing changes until Done. */
class WidgetSettings : Activity() {
    private lateinit var background: RadioGroup
    private lateinit var button: RadioGroup

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val answer = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
        setResult(RESULT_CANCELED, answer)
        // The launcher has to be able to open this, so any app can.
        val about = AppWidgetManager.getInstance(this)?.getAppWidgetInfo(id)
        if (about?.provider != ComponentName(this, BardWidget::class.java)) return finish()

        setTitle(R.string.widget_background)
        setContentView(R.layout.widget_settings)
        background = findViewById(R.id.widget_background)
        button = findViewById(R.id.widget_button)
        val styles = stylesOf(this)
        if (savedInstanceState == null) {
            styles.of(id).let {
                background.check(BACKGROUNDS.getValue(it.background))
                button.check(BUTTONS.getValue(it.button))
            }
        }
        background.setOnCheckedChangeListener { _, _ -> showButtons() }
        showButtons()
        findViewById<View>(R.id.widget_done).setOnClickListener {
            styles.set(id, Style(BACKGROUNDS.chosen(background), BUTTONS.chosen(button)))
            setResult(RESULT_OK, answer)
            MainScope().launch {
                sharedKeep(applicationContext).read().await()
                sharedPainter(applicationContext).redraw()
            }
            finish()
        }
    }

    /** What was chosen before the phone was turned is checked again only after [onCreate]. */
    override fun onRestoreInstanceState(savedInstanceState: Bundle) {
        super.onRestoreInstanceState(savedInstanceState)
        showButtons()
    }

    /** With a background the button has the colour of the cover, and there is nothing to choose. */
    private fun showButtons() {
        val shown = if (BACKGROUNDS.chosen(background) == Background.None) View.VISIBLE else View.GONE
        button.visibility = shown
        findViewById<View>(R.id.widget_button_title).visibility = shown
    }

    private fun <T> Map<T, Int>.chosen(group: RadioGroup): T =
        (entries.find { it.value == group.checkedRadioButtonId } ?: entries.first()).key

    private companion object {
        val BACKGROUNDS = mapOf(
            Background.Full to R.id.widget_background_full, Background.Cover to R.id.widget_background_cover,
            Background.None to R.id.widget_background_none,
        )
        val BUTTONS = mapOf(
            PlayButton.Cover to R.id.widget_button_cover, PlayButton.Muted to R.id.widget_button_muted,
            PlayButton.Clear to R.id.widget_button_clear,
        )
    }
}
