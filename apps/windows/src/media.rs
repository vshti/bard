//! What Windows shows of the book that plays, beside the volume, and the keyboard's media keys. WebView2 could do it
//! by itself, but Windows would call it "msedgewebview2.exe".
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Clone, Default)]
pub struct Names {
    pub title: String,
    pub artist: String,
    pub album: String,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Playback {
    None,
    Paused,
    Playing,
}

/// In seconds, of the file that plays.
#[derive(Deserialize, Clone, Copy)]
pub struct Place {
    pub position: f64,
    pub duration: f64,
    pub rate: f64,
}

/// The names of the page's `MediaSessionAction`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase", tag = "action")]
pub enum Press {
    Play,
    Pause,
    PreviousTrack,
    NextTrack,
    SeekBackward,
    SeekForward,
    SeekTo {
        #[serde(rename = "seekTime")]
        seek_time: f64,
    },
}

/// Everything happens on the main thread, where the window is.
pub trait Controls: Send + Sync {
    fn names(&self, names: Names);
    /// The bytes of a picture; none takes it away.
    fn cover(&self, picture: Vec<u8>);
    fn playing(&self, playing: Playback);
    fn place(&self, place: Place);
}

#[cfg(windows)]
pub use session::Session;

#[cfg(windows)]
mod session {
    use super::{Controls, Names, Place, Playback, Press};
    use std::time::Duration;
    use windows::{
        Foundation::TypedEventHandler,
        Media::{
            MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs, SystemMediaTransportControls, SystemMediaTransportControlsButton as Button,
            SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
        },
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference},
        Win32::{Foundation::HWND, System::WinRT::ISystemMediaTransportControlsInterop},
        core::{HSTRING, Ref, Result, factory},
    };

    pub struct Session {
        controls: SystemMediaTransportControls,
    }

    impl Session {
        pub fn new(window: HWND, pressed: impl Fn(Press) + Send + Sync + Clone + 'static) -> Result<Self> {
            let factory: ISystemMediaTransportControlsInterop = factory::<SystemMediaTransportControls, _>()?;
            // SAFETY: the window is the app's own, and stays until it ends.
            let controls: SystemMediaTransportControls = unsafe { factory.GetForWindow(window) }?;
            let by_button = pressed.clone();
            controls.ButtonPressed(&TypedEventHandler::new(move |_: Ref<SystemMediaTransportControls>, e: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
                let press = match e.ok()?.Button()? {
                    Button::Play => Press::Play,
                    Button::Pause => Press::Pause,
                    Button::Previous => Press::PreviousTrack,
                    Button::Next => Press::NextTrack,
                    Button::Rewind => Press::SeekBackward,
                    Button::FastForward => Press::SeekForward,
                    _ => return Ok(()),
                };
                by_button(press);
                Ok(())
            }))?;
            controls.PlaybackPositionChangeRequested(&TypedEventHandler::new(move |_: Ref<SystemMediaTransportControls>, e: Ref<PlaybackPositionChangeRequestedEventArgs>| {
                let wanted: Duration = e.ok()?.RequestedPlaybackPosition()?.into();
                pressed(Press::SeekTo { seek_time: wanted.as_secs_f64() });
                Ok(())
            }))?;
            controls.DisplayUpdater()?.SetType(MediaPlaybackType::Music)?;
            // Until a book is open Windows shows nothing of Bard, and the keys belong to others.
            controls.SetIsEnabled(false)?;
            Ok(Self { controls })
        }

        fn set_names(&self, names: Names) -> Result<()> {
            let display = self.controls.DisplayUpdater()?;
            let music = display.MusicProperties()?;
            music.SetTitle(&HSTRING::from(names.title))?;
            music.SetArtist(&HSTRING::from(names.artist))?;
            music.SetAlbumTitle(&HSTRING::from(names.album))?;
            display.Update()
        }

        fn set_cover(&self, picture: Vec<u8>) -> Result<()> {
            #[cfg(feature = "demo")]
            eprintln!("a cover of {} bytes", picture.len());
            let display = self.controls.DisplayUpdater()?;
            if picture.is_empty() {
                display.SetThumbnail(None)?;
            } else {
                let stream = InMemoryRandomAccessStream::new()?;
                let writer = DataWriter::CreateDataWriter(&stream)?;
                writer.WriteBytes(&picture)?;
                writer.StoreAsync()?.join()?;
                writer.DetachStream()?;
                stream.Seek(0)?;
                display.SetThumbnail(&RandomAccessStreamReference::CreateFromStream(&stream)?)?;
            }
            display.Update()
        }

        fn set_playing(&self, playing: Playback) -> Result<()> {
            let c = &self.controls;
            let there = playing != Playback::None;
            c.SetIsEnabled(there)?;
            c.SetIsPlayEnabled(there)?;
            c.SetIsPauseEnabled(there)?;
            c.SetIsPreviousEnabled(there)?;
            c.SetIsNextEnabled(there)?;
            c.SetIsRewindEnabled(there)?;
            c.SetIsFastForwardEnabled(there)?;
            c.SetPlaybackStatus(match playing {
                Playback::None => MediaPlaybackStatus::Closed,
                Playback::Paused => MediaPlaybackStatus::Paused,
                Playback::Playing => MediaPlaybackStatus::Playing,
            })
        }

        fn set_place(&self, Place { position, duration, rate }: Place) -> Result<()> {
            let time = |s: f64| Duration::try_from_secs_f64(s).unwrap_or_default().into();
            let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
            timeline.SetStartTime(time(0.0))?;
            timeline.SetMinSeekTime(time(0.0))?;
            timeline.SetEndTime(time(duration))?;
            timeline.SetMaxSeekTime(time(duration))?;
            timeline.SetPosition(time(position.min(duration)))?;
            self.controls.UpdateTimelineProperties(&timeline)?;
            self.controls.SetPlaybackRate(rate)
        }
    }

    /// It is only shown: a book plays without it as well.
    fn said(what: &str, result: Result<()>) {
        if let Err(e) = result {
            eprintln!("media controls, {what}: {e}");
        }
    }

    impl Controls for Session {
        fn names(&self, names: Names) {
            said("names", self.set_names(names));
        }
        fn cover(&self, picture: Vec<u8>) {
            said("cover", self.set_cover(picture));
        }
        fn playing(&self, playing: Playback) {
            said("state", self.set_playing(playing));
        }
        fn place(&self, place: Place) {
            said("place", self.set_place(place));
        }
    }
}
