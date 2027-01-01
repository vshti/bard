import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.Timer;
import Toybox.WatchUi;

const GOLD = 0xf0b866;
const DIM = 0xa8a2bd;
const DARK = 0x2e2747;

//! Where the buttons are, in parts of the screen's width.
module Places {
  const MIDDLE = 0.5;
  const ROW = 0.53;
  const SIDE = 0.27;
  const LOW_ROW = 0.87;
  const LOW_SIDE = 0.11;
}

//! The chapter, the time left and the buttons, on a round screen.
class BardView extends WatchUi.View {
  private var _remote as Remote;
  private var _link as Link;
  private var _timer as Timer.Timer = new Timer.Timer();

  function initialize(remote as Remote, link as Link) {
    View.initialize();
    _remote = remote;
    _link = link;
  }

  function onShow() as Void {
    _timer.start(method(:onTick), 1000, true);
    _link.look();
  }

  function onHide() as Void {
    _timer.stop();
  }

  function onTick() as Void {
    _link.tick();
    WatchUi.requestUpdate();
  }

  function onUpdate(dc as Dc) as Void {
    dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
    dc.clear();
    dc.setAntiAlias(true);
    var code = _remote.code;
    if (_remote.trouble == Remote.NO_PHONE) {
      says(dc, "No phone", "Your watch isn't connected to your phone.");
    } else if (_remote.trouble == Remote.NO_BARD) {
      says(dc, "No answer", "Open Bard on your phone and turn on the watch in Settings.");
    } else if (code != null) {
      says(dc, code, "Allow this code in Bard's Settings on your phone.");
    } else if (!_remote.isKnown()) {
      says(dc, "Bard", "Looking for your phone…");
    } else if (!_remote.hasBook()) {
      says(dc, "No book yet", "Start a book in Bard on your phone.");
    } else {
      player(dc);
    }
  }

  //! No player: what is the matter, and what to do.
  private function says(dc as Dc, title as String, text as String) as Void {
    var w = dc.getWidth();
    dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
    dc.drawText(w / 2, w * 0.3, Graphics.FONT_MEDIUM, title, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
    lines(dc, text, Graphics.FONT_TINY, w * 0.58, w * 0.8, dc.getFontHeight(Graphics.FONT_TINY) * 3.6);
    if (_remote.trouble != null) {
      dc.setColor(DIM, Graphics.COLOR_TRANSPARENT);
      dc.drawText(w / 2, w * 0.87, Graphics.FONT_XTINY, _remote.status().toString(), Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }
  }

  //! As many lines as fit, around the height `y`.
  private function lines(dc as Dc, text as String, font as FontDefinition, y as Numeric, width as Numeric, height as Numeric) as Void {
    var fits = Graphics.fitTextToArea(text, font, width.toNumber(), height.toNumber(), true);
    dc.drawText(dc.getWidth() / 2, y, font, fits != null ? fits : text, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
  }

  private function player(dc as Dc) as Void {
    var now = System.getTimer();
    var w = dc.getWidth();
    var middle = w / 2;
    ring(dc, _remote.part(now));

    dc.setColor(DIM, Graphics.COLOR_TRANSPARENT);
    lines(dc, _remote.text("b"), Graphics.FONT_XTINY, w * 0.14, w * 0.62, dc.getFontHeight(Graphics.FONT_XTINY));
    dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
    lines(dc, _remote.text("c"), Graphics.FONT_TINY, w * 0.29, w * 0.8, dc.getFontHeight(Graphics.FONT_TINY) * 2.5);

    var row = w * Places.ROW;
    dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
    dc.fillCircle(middle, row, w * 0.105);
    dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
    if (_remote.wantsSound()) {
      bars(dc, middle, row, w * 0.045);
    } else {
      triangle(dc, middle, row, w * 0.055);
    }
    dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
    skip(dc, middle - w * Places.SIDE, row, -1, _remote.number("kb"));
    skip(dc, middle + w * Places.SIDE, row, 1, _remote.number("kf"));

    var note = _remote.note(now);
    var chapter = _remote.chapterLeft(now);
    var book = _remote.bookLeft(now);
    if (note != null) {
      dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
      lines(dc, note, Graphics.FONT_XTINY, w * 0.73, w * 0.72, dc.getFontHeight(Graphics.FONT_XTINY) * 2.5);
    } else {
      if (chapter != null) {
        dc.drawText(middle, w * 0.695, Graphics.FONT_TINY, clockOf(chapter) + " left", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
      }
      if (book != null) {
        dc.setColor(DIM, Graphics.COLOR_TRANSPARENT);
        dc.drawText(middle, w * 0.775, Graphics.FONT_XTINY, lengthOf(book) + " in book", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
      }
    }

    dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
    bookmark(dc, middle - w * Places.LOW_SIDE, w * Places.LOW_ROW, w * 0.026);
    var sleeps = _remote.sleepLeft(now);
    if (sleeps == null) {
      moon(dc, middle + w * Places.LOW_SIDE, w * Places.LOW_ROW, w * 0.032);
    } else {
      dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
      moon(dc, middle + w * (Places.LOW_SIDE - 0.045), w * Places.LOW_ROW, w * 0.032);
      var left = sleeps == _remote.CHAPTER_END ? "end" : ((sleeps + 59) / 60).toString();
      dc.drawText(middle + w * (Places.LOW_SIDE - 0.005), w * Places.LOW_ROW, Graphics.FONT_XTINY, left, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }
  }

  //! How far the chapter is, along the edge from the top.
  private function ring(dc as Dc, part as Float) as Void {
    var middle = dc.getWidth() / 2;
    dc.setPenWidth(8);
    dc.setColor(DARK, Graphics.COLOR_TRANSPARENT);
    dc.drawCircle(middle, middle, middle - 6);
    var degrees = (part * 360).toNumber();
    if (degrees > 0) {
      dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
      if (degrees >= 360) {
        dc.drawCircle(middle, middle, middle - 6);
      } else {
        dc.drawArc(middle, middle, middle - 6, Graphics.ARC_CLOCKWISE, 90, (450 - degrees) % 360);
      }
    }
    dc.setPenWidth(1);
  }

  private function bars(dc as Dc, x as Numeric, y as Numeric, r as Float) as Void {
    dc.fillRectangle(x - r * 0.9, y - r, r * 0.6, r * 2);
    dc.fillRectangle(x + r * 0.3, y - r, r * 0.6, r * 2);
  }

  private function triangle(dc as Dc, x as Numeric, y as Numeric, r as Float) as Void {
    dc.fillPolygon([[x - r * 0.65, y - r], [x - r * 0.65, y + r], [x + r, y]] as Array<Graphics.Point2D>);
  }

  //! A turned arrow around the number of seconds.
  private function skip(dc as Dc, x as Numeric, y as Numeric, way as Number, seconds as Number) as Void {
    var r = dc.getWidth() * 0.078;
    dc.setPenWidth(5);
    if (way > 0) {
      dc.drawArc(x, y, r, Graphics.ARC_CLOCKWISE, 90, 130);
    } else {
      dc.drawArc(x, y, r, Graphics.ARC_COUNTER_CLOCKWISE, 90, 50);
    }
    dc.setPenWidth(1);
    var tip = r * 0.36;
    dc.fillPolygon([[x - way * tip * 0.6, y - r - tip], [x - way * tip * 0.6, y - r + tip], [x + way * tip, y - r]] as Array<Graphics.Point2D>);
    dc.drawText(x, y, Graphics.FONT_XTINY, seconds.toString(), Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
  }

  private function bookmark(dc as Dc, x as Float, y as Float, r as Float) as Void {
    dc.fillPolygon([[x - r, y - r * 1.5], [x + r, y - r * 1.5], [x + r, y + r * 1.5], [x, y + r * 0.6], [x - r, y + r * 1.5]] as Array<Graphics.Point2D>);
  }

  private function moon(dc as Dc, x as Float, y as Float, r as Float) as Void {
    dc.fillCircle(x, y, r);
    dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
    dc.fillCircle(x + r * 0.55, y - r * 0.35, r * 0.85);
    dc.setColor(GOLD, Graphics.COLOR_TRANSPARENT);
  }
}
