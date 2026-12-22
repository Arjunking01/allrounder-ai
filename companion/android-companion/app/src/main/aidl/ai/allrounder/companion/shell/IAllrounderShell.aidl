package ai.allrounder.companion.shell;

import android.os.Bundle;
import android.view.Surface;

interface IAllrounderShell {
    void destroy() = 16777114;
    Bundle createDisplay(in Surface surface, int width, int height, int densityDpi);
    boolean releaseDisplay(int displayId);
    boolean launchApp(String packageName, int displayId);
    boolean injectTap(int displayId, int x, int y);
    boolean injectScroll(int displayId, int x, int y, int deltaY);
    boolean injectBack(int displayId);
    boolean keepAlive(int displayId);
}
