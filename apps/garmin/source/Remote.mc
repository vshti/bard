import Toybox.Lang;
import Toybox.Math;

//! What Bard on the phone said last, and how the book stands by now. Times are in seconds of the book, `now` in
//! milliseconds. `Desk.kt` in the Android app is the other side, and tells what the short names are for.
class Remote {
  enum Trouble {
    NO_PHONE,
    NO_BARD
  }

  //! What this stays on the screen for.
  const NOTE_MS = 2500;
  const CHAPTER_END = -1;

  //! The code that Bard shows too, while it waits to be let in.
  var code as String? = null;
  var trouble as Trouble? = null;
  private var _status as Number = 0;
  private var _said as Dictionary? = null;
  private var _saidAt as Number = 0;
  private var _note as String? = null;
  private var _noteAt as Number = 0;

  function initialize() {}

  //! An answer of Bard's. False when it is none.
  function hears(said as Object?, now as Number) as Boolean {
    if (!(said instanceof Dictionary)) {
      return false;
    }
    var all = said as Dictionary;
    if (!(all["v"] instanceof Number)) {
      return false;
    }
    trouble = null;
    var asks = all["ask"];
    code = asks instanceof String ? asks as String : null;
    _said = all;
    _saidAt = now;
    hearsDone(all, now);
    return true;
  }

  //! Only what became of a button, when the rest is old already.
  function hearsDone(said as Object?, now as Number) as Void {
    if (!(said instanceof Dictionary)) {
      return;
    }
    var all = said as Dictionary;
    if (all["m"] instanceof Number) {
      notes(all["m"] == 1 ? "Bookmark set" : "No bookmark set", now);
    }
    if (all["o"] instanceof Number) {
      notes("Press Play on phone or headphones", now);
    }
  }

  //! The phone, or Bard on it, didn't answer.
  function fails(what as Trouble, status as Number) as Void {
    trouble = what;
    _status = status;
  }

  //! Garmin's number for it, small on the screen: it tells more than the words.
  function status() as Number {
    return _status;
  }

  function notes(text as String, now as Number) as Void {
    _note = text;
    _noteAt = now;
  }

  //! What goes before everything else for a moment: what was done, or what is wrong with the sound.
  function note(now as Number) as String? {
    if (_note != null && now - _noteAt < NOTE_MS) {
      return _note;
    }
    var said = text("t");
    return said.length() > 0 ? said : null;
  }

  function isKnown() as Boolean {
    return _said != null;
  }

  function hasBook() as Boolean {
    return text("b").length() > 0;
  }

  function text(name as String) as String {
    var said = _said;
    var value = said != null ? said[name] : null;
    return value instanceof String ? value as String : "";
  }

  function number(name as String) as Number {
    var said = _said;
    var value = said != null ? said[name] : null;
    return value instanceof Number || value instanceof Long ? (value as Number or Long).toNumber() : 0;
  }

  private function isSet(name as String) as Boolean {
    var said = _said;
    return said != null && said.hasKey(name);
  }

  function wantsSound() as Boolean {
    return number("g") == 1;
  }

  function hasSound() as Boolean {
    return number("n") == 1;
  }

  //! So much of the book has played since Bard said how it stands.
  private function since(now as Number) as Number {
    return hasSound() ? ((now - _saidAt).toFloat() * number("x") / 100000).toNumber() : 0;
  }

  function inChapter(now as Number) as Number {
    var at = number("p") + since(now);
    var length = number("l");
    return length > 0 && at > length ? length : at;
  }

  //! Null when Bard doesn't know how long it is.
  function chapterLeft(now as Number) as Number? {
    var length = number("l");
    return length > 0 ? length - inChapter(now) : null;
  }

  function bookLeft(now as Number) as Number? {
    var left = number("r") - since(now);
    return left > 0 ? left : null;
  }

  //! Of the chapter, 0 to 1.
  function part(now as Number) as Float {
    var length = number("l");
    return length > 0 ? inChapter(now).toFloat() / length : 0.0f;
  }

  //! Null without a sleep timer, `CHAPTER_END` when it waits for that.
  function sleepLeft(now as Number) as Number? {
    if (!isSet("z")) {
      return null;
    }
    var left = number("z");
    if (left == CHAPTER_END) {
      return left;
    }
    left -= (now - _saidAt) / 1000;
    return left > 0 ? left : 0;
  }

  //! The button was pressed: the screen doesn't wait for Bard.
  function shows(ask as Dictionary, now as Number) as Void {
    var said = _said;
    if (said == null) {
      return;
    }
    var at = inChapter(now);
    var left = bookLeft(now);
    var sleeps = sleepLeft(now);
    var what = ask["do"] as String;
    if (what.equals("play")) {
      said["g"] = 1;
    } else if (what.equals("pause")) {
      said["g"] = 0;
      said["n"] = 0;
    } else if (what.equals("skip")) {
      var n = ask["n"] as Number;
      var by = n < 0 ? n * number("kb") : n * number("kf");
      if (at + by < 0) {
        by = -at;
      }
      at += by;
      left = left != null ? left - by : 0;
    } else if (what.equals("sleep")) {
      var minutes = ask["min"] as Number;
      sleeps = minutes == 0 ? null : minutes < 0 ? CHAPTER_END : minutes * 60;
    }
    said["p"] = at;
    said["r"] = left != null ? left : 0;
    if (sleeps != null) {
      said["z"] = sleeps;
    } else {
      said.remove("z");
    }
    _saidAt = now;
  }
}

//! 65 is "1:05", 3900 is "1:05:00".
function clockOf(seconds as Number) as String {
  var hours = seconds / 3600;
  var minutes = (seconds / 60) % 60;
  var rest = (seconds % 60).format("%02d");
  return hours > 0 ? hours + ":" + minutes.format("%02d") + ":" + rest : minutes + ":" + rest;
}

//! 3900 is "1 h 5 min".
function lengthOf(seconds as Number) as String {
  var minutes = (seconds + 59) / 60;
  if (minutes < 60) {
    return minutes + " min";
  }
  return minutes / 60 + " h" + (minutes % 60 > 0 ? " " + minutes % 60 + " min" : "");
}
