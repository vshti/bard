import Toybox.Lang;
import Toybox.Test;

function aBook() as Dictionary {
  return {
    "v" => 1, "b" => "A title", "c" => "One", "p" => 100, "l" => 600, "r" => 5000, "x" => 150,
    "g" => 1, "n" => 1, "kb" => 10, "kf" => 30
  };
}

(:test)
function itCountsOnBetweenTheAnswers(logger as Logger) as Boolean {
  var remote = new Remote();
  Test.assert(!remote.isKnown());
  Test.assert(remote.hears(aBook(), 1000));
  Test.assertEqual(remote.inChapter(1000), 100);
  Test.assertEqual(remote.inChapter(11000), 115);
  Test.assertEqual(remote.chapterLeft(11000) as Number, 485);
  Test.assertEqual(remote.bookLeft(11000) as Number, 4985);
  Test.assertEqual(remote.inChapter(9999000), 600);
  Test.assert(remote.bookLeft(9999000) == null);
  return true;
}

(:test)
function aPressShowsAtOnce(logger as Logger) as Boolean {
  var remote = new Remote();
  remote.hears(aBook(), 0);
  remote.shows({ "do" => "skip", "n" => 2 }, 10000);
  Test.assertEqual(remote.inChapter(10000), 175);
  Test.assertEqual(remote.bookLeft(10000) as Number, 4925);
  remote.shows({ "do" => "skip", "n" => -50 }, 10000);
  Test.assertEqual(remote.inChapter(10000), 0);
  remote.shows({ "do" => "pause" }, 20000);
  Test.assert(!remote.wantsSound());
  Test.assertEqual(remote.inChapter(90000), 15);
  remote.shows({ "do" => "play" }, 90000);
  Test.assert(remote.wantsSound() && !remote.hasSound());
  return true;
}

(:test)
function theSleepTimerCountsDown(logger as Logger) as Boolean {
  var remote = new Remote();
  remote.hears(aBook(), 0);
  Test.assert(remote.sleepLeft(0) == null);
  remote.shows({ "do" => "sleep", "min" => 15 }, 0);
  Test.assertEqual(remote.sleepLeft(60000) as Number, 840);
  remote.shows({ "do" => "pause" }, 60000);
  Test.assertEqual(remote.sleepLeft(60000) as Number, 840);
  remote.shows({ "do" => "sleep", "min" => -1 }, 0);
  Test.assertEqual(remote.sleepLeft(60000) as Number, -1);
  remote.shows({ "do" => "sleep", "min" => 0 }, 0);
  Test.assert(remote.sleepLeft(0) == null);
  return true;
}

(:test)
function itTellsWhatTheAnswerIs(logger as Logger) as Boolean {
  var remote = new Remote();
  Test.assert(!remote.hears(null, 0));
  Test.assert(!remote.hears("no", 0));
  Test.assert(!remote.hears({ "a" => 1 }, 0));
  Test.assert(remote.hears({ "v" => 1, "ask" => "4821" }, 0));
  Test.assertEqual(remote.code as String, "4821");
  Test.assert(!remote.hasBook());
  remote.fails(Remote.NO_PHONE, -104);
  var book = aBook();
  book["m"] = 1;
  Test.assert(remote.hears(book, 0));
  Test.assert(remote.code == null && remote.trouble == null && remote.hasBook());
  Test.assertEqual(remote.note(1000) as String, "Bookmark set");
  Test.assert(remote.note(3000) == null);
  return true;
}

(:test)
function skipsGoTogether(logger as Logger) as Boolean {
  var queue = new Queue();
  queue.add({ "do" => "skip", "n" => 1 });
  queue.add({ "do" => "skip", "n" => 1 });
  queue.add({ "do" => "skip", "n" => -1 });
  queue.add({ "do" => "pause" });
  queue.add({ "do" => "skip", "n" => 1 });
  Test.assertEqual((queue.next() as Dictionary)["n"] as Number, 2);
  Test.assertEqual((queue.next() as Dictionary)["n"] as Number, -1);
  Test.assertEqual((queue.next() as Dictionary)["do"] as String, "pause");
  Test.assertEqual((queue.next() as Dictionary)["n"] as Number, 1);
  Test.assert(queue.next() == null && queue.isEmpty());
  return true;
}

(:test)
function timesReadWell(logger as Logger) as Boolean {
  Test.assertEqual(clockOf(65), "1:05");
  Test.assertEqual(clockOf(3900), "1:05:00");
  Test.assertEqual(lengthOf(61), "2 min");
  Test.assertEqual(lengthOf(3600), "1 h");
  Test.assertEqual(lengthOf(3900), "1 h 5 min");
  return true;
}
