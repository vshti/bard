import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class BardApp extends Application.AppBase {
  function initialize() {
    AppBase.initialize();
  }

  function getInitialView() as [Views] or [Views, InputDelegates] {
    var remote = new Remote();
    var link = new Link(remote);
    return [new BardView(remote, link), new BardDelegate(remote, link)];
  }
}
