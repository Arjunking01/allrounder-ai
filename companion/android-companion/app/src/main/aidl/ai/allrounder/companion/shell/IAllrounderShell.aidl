package ai.allrounder.companion.shell;

import android.os.Bundle;
import android.view.Surface;

interface IAllrounderShell {
    void destroy() = 16777114;
    Bundle createDisplay(in Surface surface, int width, int height, int densityDpi) = 1;
    boolean releaseDisplay(int displayId) = 2;
    boolean launchApp(String packageName, int displayId) = 3;
    boolean injectTap(int displayId, int x, int y) = 4;
    boolean injectScroll(int displayId, int x, int y, int deltaY) = 5;
    boolean injectBack(int displayId) = 6;
    boolean keepAlive(int displayId) = 7;
}
