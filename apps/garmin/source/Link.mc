import Toybox.Application.Storage;
import Toybox.Communications;
import Toybox.Cryptography;
import Toybox.Lang;
import Toybox.PersistedContent;
import Toybox.System;
import Toybox.WatchUi;

//! The way to Bard. Garmin Connect makes the request on the phone, so this is the phone itself, and nothing goes out to
//! a network. `Server.kt` in the Android app answers.
const PHONE = "http://127.0.0.1:27315/v1";

class Link {
  private const LOOK_MS = 10000;
  //! Just after a press the sound may still be on its way.
  private const SOON_MS = 2000;
  private const WAITS_MS = 3000;
  //! Without an answer for so long there comes none.
  private const LOST_MS = 30000;
  private const SECRET = "secret";

  private var _remote as Remote;
  private var _queue as Queue = new Queue();
  private var _secret as String;
  private var _isAsking as Boolean = false;
  private var _askedAt as Number = 0;
  private var _nextAt as Number;

  function initialize(remote as Remote) {
    _remote = remote;
    _nextAt = System.getTimer();
    var kept = Storage.getValue(SECRET);
    if (kept instanceof String) {
      _secret = kept as String;
    } else {
      _secret = makeSecret();
      Storage.setValue(SECRET, _secret);
    }
  }

  //! Four digits for the eye, and 96 bits.
  private function makeSecret() as String {
    var bytes = Cryptography.randomBytes(14);
    var code = (bytes[0] * 256 + bytes[1]) % 10000;
    var text = code.format("%04d");
    for (var i = 2; i < 14; i++) {
      text += bytes[i].format("%02x");
    }
    return text;
  }

  //! A button.
  function press(ask as Dictionary) as Void {
    if (!_remote.hasBook()) {
      look();
      return;
    }
    _remote.shows(ask, System.getTimer());
    _queue.add(ask);
    go();
    WatchUi.requestUpdate();
  }

  //! Now, and not when it is time for it.
  function look() as Void {
    _nextAt = System.getTimer();
    tick();
  }

  //! Every second while the app is on the screen.
  function tick() as Void {
    var now = System.getTimer();
    if (_isAsking && now - _askedAt > LOST_MS) {
      _isAsking = false;
    }
    if (!_isAsking && now - _nextAt >= 0) {
      go();
    }
  }

  private function go() as Void {
    if (_isAsking) {
      return;
    }
    var ask = _queue.next();
    if (ask == null) {
      ask = { "do" => "look" };
    }
    _isAsking = true;
    _askedAt = System.getTimer();
    Communications.makeWebRequest(
      PHONE,
      ask as Dictionary<Object, Object>,
      {
        :method => Communications.HTTP_REQUEST_METHOD_POST,
        :headers => {
          "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON,
          "Bard-Watch" => _secret
        },
        :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
      },
      method(:onAnswer)
    );
  }

  function onAnswer(status as Number, said as Dictionary or String or PersistedContent.Iterator or Null) as Void {
    _isAsking = false;
    var now = System.getTimer();
    if (status != 200) {
      System.println("no answer: " + status);
      _queue.clear(); // pressed for something that isn't so any more
      _remote.fails(status == Communications.BLE_CONNECTION_UNAVAILABLE ? Remote.NO_PHONE : Remote.NO_BARD, status);
      _nextAt = now + WAITS_MS;
    } else if (!_queue.isEmpty()) {
      // What was pressed meanwhile is not in this answer.
      _remote.hearsDone(said, now);
      go();
      return;
    } else {
      if (!_remote.hears(said, now)) {
        System.println(said);
        _remote.fails(Remote.NO_BARD, status);
      }
      _nextAt = now + (_remote.code != null ? WAITS_MS : _remote.wantsSound() != _remote.hasSound() ? SOON_MS : LOOK_MS);
    }
    WatchUi.requestUpdate();
  }
}
