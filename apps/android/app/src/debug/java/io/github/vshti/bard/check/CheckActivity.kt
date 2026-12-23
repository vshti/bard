package io.github.vshti.bard.check

import android.os.Bundle
import android.view.WindowManager
import com.getcapacitor.BridgeActivity
import com.getcapacitor.CapConfig
import io.github.vshti.bard.bridge.BardPlugin

/**
 * "Bard check", in debug builds only: the same Capacitor screen and address
 * (https://localhost) as Bard itself, showing `check.html`.
 */
class CheckActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        config = CapConfig.Builder(this).setLoggingEnabled(false).setStartPath("/check.html").create()
        registerPlugin(BardPlugin::class.java)
        registerPlugin(CheckPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
