import Toybox.Attention;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

//! START plays and pauses, UP and DOWN skip, and UP held opens the menu. The same is on the screen for a finger.
class BardDelegate extends WatchUi.BehaviorDelegate {
  private var _remote as Remote;
  private var _link as Link;

  function initialize(remote as Remote, link as Link) {
    BehaviorDelegate.initialize();
    _remote = remote;
    _link = link;
  }

  function onKey(event as KeyEvent) as Boolean {
    var key = event.getKey();
    if (key == WatchUi.KEY_ENTER || key == WatchUi.KEY_START) {
      playOrPause();
    } else if (key == WatchUi.KEY_UP) {
      skip(-1);
    } else if (key == WatchUi.KEY_DOWN) {
      skip(1);
    } else {
      return false; // BACK leaves, as everywhere
    }
    return true;
  }

  function onTap(event as ClickEvent) as Boolean {
    var at = event.getCoordinates();
    var w = System.getDeviceSettings().screenWidth.toFloat();
    var x = at[0] / w - Places.MIDDLE;
    var y = at[1] / w;
    if (y > Places.LOW_ROW - 0.07) {
      if (x < 0) {
        mark();
      } else {
        openSleep();
      }
    } else if (y > Places.ROW - 0.14 && y < Places.ROW + 0.14) {
      if (x < -Places.SIDE / 2) {
        skip(-1);
      } else if (x > Places.SIDE / 2) {
        skip(1);
      } else {
        playOrPause();
      }
    }
    return true;
  }

  //! Up and down are not for anything, and must not count as the buttons of that name.
  function onSwipe(event as SwipeEvent) as Boolean {
    var way = event.getDirection();
    return way == WatchUi.SWIPE_UP || way == WatchUi.SWIPE_DOWN;
  }

  function onMenu() as Boolean {
    if (!_remote.hasBook()) {
      return true;
    }
    var menu = new WatchUi.Menu2({ :title => "Bard" });
    menu.addItem(new WatchUi.MenuItem("Bookmark here", null, :mark, null));
    menu.addItem(new WatchUi.MenuItem("Sleep timer", null, :sleep, null));
    WatchUi.pushView(menu, new MenuDelegate(self), WatchUi.SLIDE_UP);
    return true;
  }

  function mark() as Void {
    _link.press({ "do" => "mark" });
  }

  function openSleep() as Void {
    if (!_remote.hasBook()) {
      return;
    }
    var menu = new WatchUi.Menu2({ :title => "Sleep timer" });
    if (_remote.sleepLeft(System.getTimer()) != null) {
      menu.addItem(new WatchUi.MenuItem("Turn off", null, 0, null));
    }
    menu.addItem(new WatchUi.MenuItem("End of chapter", null, _remote.CHAPTER_END, null));
    var times = [15, 30, 45, 60] as Array<Number>;
    for (var i = 0; i < times.size(); i++) {
      menu.addItem(new WatchUi.MenuItem(times[i] + " minutes", null, times[i], null));
    }
    WatchUi.pushView(menu, new SleepDelegate(_link), WatchUi.SLIDE_UP);
  }

  private function playOrPause() as Void {
    _link.press({ "do" => _remote.wantsSound() ? "pause" : "play" });
    buzz();
  }

  private function skip(n as Number) as Void {
    _link.press({ "do" => "skip", "n" => n });
    buzz();
  }

  //! Short: it was felt, without looking.
  private function buzz() as Void {
    if (Attention has :vibrate) {
      Attention.vibrate([new Attention.VibeProfile(40, 40)] as Array<Attention.VibeProfile>);
    }
  }
}

class MenuDelegate extends WatchUi.Menu2InputDelegate {
  private var _buttons as BardDelegate;

  function initialize(buttons as BardDelegate) {
    Menu2InputDelegate.initialize();
    _buttons = buttons;
  }

  function onSelect(item as MenuItem) as Void {
    WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);
    if (item.getId() == :mark) {
      _buttons.mark();
    } else {
      _buttons.openSleep();
    }
  }
}

class SleepDelegate extends WatchUi.Menu2InputDelegate {
  private var _link as Link;

  function initialize(link as Link) {
    Menu2InputDelegate.initialize();
    _link = link;
  }

  function onSelect(item as MenuItem) as Void {
    WatchUi.popView(WatchUi.SLIDE_DOWN);
    _link.press({ "do" => "sleep", "min" => item.getId() as Number });
  }
}
