//! A second Bard without a window, which writes down what it hears: `bard.exe --hear <folder of the model> <threads>`.
//! It is a process of its own so that it can go slower than all else on this PC, gives back its memory (over a
//! gigabyte) when it ends, and can't take the book that plays down with it.
//!
//! In: the rate and the number of samples (`u32`), then the samples (`f32`), over and over. Out: `ready`, then a line
//! of JSON for each, `[[<ms>, "<word>", <how sure, 0 to 100>], …]`. It ends with its input.
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineRecognizerResult, OfflineTransducerModelConfig};
use std::{
    io::{Read, Write},
    path::Path,
};

pub const HEAR: &str = "--hear";
pub const READY: &str = "ready";
/// The files of the model that are needed.
pub const MODEL: [&str; 5] = ["encoder.int8.onnx", "encoder.int8.weights", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];
/// Longer pieces never come.
const MOST_SAMPLES: usize = 192_000 * 60;

/// A word is over by then, and a stretch without one that is this long is worth another try.
const WORD_MS: u32 = 800;
const HOLE_MS: u32 = 3_000;
const AROUND_MS: u32 = 500;

/// A word: when it begins in the piece, and how sure it is, in percent.
pub type Word = (u32, String, u8);

pub fn hear(model: &Path, threads: i32) -> Result<(), String> {
    let file = |name: &str| Some(model.join(name).to_string_lossy().into_owned());
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig { encoder: file(MODEL[0]), decoder: file(MODEL[2]), joiner: file(MODEL[3]) };
    config.model_config.tokens = file(MODEL[4]);
    config.model_config.model_type = Some("nemo_transducer".into());
    config.model_config.num_threads = threads;
    let recognizer = OfflineRecognizer::create(&config).ok_or("the model can't be read")?;
    let (mut input, mut output) = (std::io::stdin().lock(), std::io::stdout().lock());
    let mut say = |line: &str| writeln!(output, "{line}").and_then(|()| output.flush()).map_err(|e| e.to_string());
    say(READY)?;
    let mut head = [0; 8];
    while input.read_exact(&mut head).is_ok() {
        let number = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().expect("four bytes"));
        let (rate, count) = (number(0), number(4) as usize);
        if count > MOST_SAMPLES {
            return Err("too much at once".into());
        }
        let mut bytes = vec![0; count * 4];
        input.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let samples: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().expect("four bytes"))).collect();
        let words = without_holes(&samples, rate, |samples| {
            let stream = recognizer.create_stream();
            stream.accept_waveform(rate as i32, samples);
            recognizer.decode(&stream);
            stream.get_result().map(|r| words_of(&r)).unwrap_or_default()
        });
        say(&serde_json::to_string(&words).map_err(|e| e.to_string())?)?;
    }
    Ok(())
}

/// The model now and then leaves out a whole sentence, most often the first. Where nothing was understood for a while,
/// it hears that stretch once more, by itself.
fn without_holes(samples: &[f32], rate: u32, listen: impl Fn(&[f32]) -> Vec<Word>) -> Vec<Word> {
    let words = listen(samples);
    let ms_of = |i: usize| (i as u64 * 1000 / u64::from(rate)) as u32;
    let end = ms_of(samples.len());
    let begins = words.iter().map(|w| w.0).chain([end]);
    let ends = [0].into_iter().chain(words.iter().map(|w| (w.0 + WORD_MS).min(end)));
    let holes: Vec<(u32, u32)> = ends.zip(begins).filter(|(from, to)| to.saturating_sub(*from) >= HOLE_MS && *to - *from < end).collect();
    let mut all = words;
    for (from, to) in holes {
        // A little more on both sides, so that no word is cut in two; what lies there is known already.
        let at = |ms: u32| (u64::from(ms) * u64::from(rate) / 1000) as usize;
        let first = from.saturating_sub(AROUND_MS);
        let stretch = &samples[at(first)..at(to + AROUND_MS).min(samples.len())];
        all.extend(listen(stretch).into_iter().map(|(ms, word, sure)| (first + ms, word, sure)).filter(|w| (from..to.saturating_sub(AROUND_MS / 2)).contains(&w.0)));
    }
    all.sort_by_key(|w| w.0);
    all
}

/// The model's parts of words, put together. One that begins with a space begins a word.
fn words_of(r: &OfflineRecognizerResult) -> Vec<Word> {
    let times = r.timestamps.as_deref().unwrap_or_default();
    let mut words: Vec<(u32, String, Vec<f32>)> = Vec::new();
    for (i, token) in r.tokens.iter().enumerate() {
        let part = token.trim_start_matches([' ', '▁']);
        if words.is_empty() || part.len() < token.len() {
            words.push((times.get(i).map_or(0, |t| (t.max(0.0) * 1000.0).round() as u32), String::new(), Vec::new()));
        }
        let word = words.last_mut().expect("one was put there");
        word.1.push_str(part);
        word.2.extend(r.ys_log_probs.get(i));
    }
    let sure = |logs: &[f32]| if logs.is_empty() { 100.0 } else { (logs.iter().sum::<f32>() / logs.len() as f32).exp() * 100.0 };
    words.into_iter().filter(|(_, word, _)| !word.is_empty()).map(|(ms, word, logs)| (ms, word, sure(&logs).round().clamp(0.0, 100.0) as u8)).collect()
}
