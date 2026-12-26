package com.suprasuta.omirecorder;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeepAlivePlugin.class);
        super.onCreate(savedInstanceState);
    }

    /** Back goes to the home screen instead of closing the app, so a sync or recording carries on. */
    @Override
    public void onBackPressed() { moveTaskToBack(true); }

    /** While the service runs, keep the page's scripts going when the app is in the background. */
    @Override
    public void onPause() {
        super.onPause();
        if (KeepAliveService.running && getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().onResume();
            getBridge().getWebView().resumeTimers();
        }
    }
}
