package io.github.vshti.bard.bridge

import android.os.Bundle
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BardPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
