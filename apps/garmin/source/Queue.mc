import Toybox.Lang;

//! What was pressed and hasn't gone to the phone yet: one request at a time, and skips go together.
class Queue {
  private var _asks as Array<Dictionary> = [] as Array<Dictionary>;

  function initialize() {}

  function add(ask as Dictionary) as Void {
    var size = _asks.size();
    if (size > 0 && isSkip(ask)) {
      var last = _asks[size - 1];
      if (isSkip(last) && ((last["n"] as Number) < 0) == ((ask["n"] as Number) < 0)) {
        last["n"] = (last["n"] as Number) + (ask["n"] as Number);
        return;
      }
    }
    _asks.add(ask);
  }

  private function isSkip(ask as Dictionary) as Boolean {
    return (ask["do"] as String).equals("skip");
  }

  function isEmpty() as Boolean {
    return _asks.size() == 0;
  }

  function next() as Dictionary? {
    if (_asks.size() == 0) {
      return null;
    }
    var first = _asks[0];
    _asks = _asks.slice(1, null) as Array<Dictionary>;
    return first;
  }

  function clear() as Void {
    _asks = [] as Array<Dictionary>;
  }
}
