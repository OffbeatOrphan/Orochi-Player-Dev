use std::fmt;

/// What went wrong, said as the viewer reads it. It never holds an address or a key: both can be secret.
///
/// The number is the HTTP status of the answer, when there was one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Problem {
    LinkMissing,
    LinkUnreadable,
    LinkNotKaiju(Option<u16>),
    LinkRefused(Option<u16>),
    KaijuSilent(Option<u16>),
    KeyMissing,
    KeyRefused(Option<u16>),
    TmdbSilent(Option<u16>),
    SettingsUnreadable,
    SettingsNotSaved,
    AlreadyPlaying,
    MpvMissing,
    MpvFailed,
    NothingFound,
    NothingPlays,
    NeverPlays,
    ListTooOld,
    VideoFailed,
    PlaceNotSaved,
}

impl Problem {
    /// As the code calls it, for the Field Notes.
    pub(crate) fn name(self) -> String {
        let name = format!("{self:?}");
        name.split('(').next().unwrap_or_default().to_owned()
    }

    pub(crate) fn status(self) -> Option<u16> {
        match self {
            Self::LinkNotKaiju(status)
            | Self::LinkRefused(status)
            | Self::KaijuSilent(status)
            | Self::KeyRefused(status)
            | Self::TmdbSilent(status) => status,
            _ => None,
        }
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::LinkMissing => "Paste your install link here.",
            Self::LinkUnreadable => {
                "This is not a full link. Copy the one that starts with http from the Install page."
            }
            Self::LinkNotKaiju(_) => {
                "Something answered, but it is not Codename: Kaiju. Check the link."
            }
            Self::LinkRefused(_) => {
                "Codename: Kaiju does not know this link. Copy a new one from the Install page."
            }
            Self::KaijuSilent(_) => {
                "Codename: Kaiju did not answer. Check that it is running, then try again."
            }
            Self::KeyMissing => "Paste your TMDB key here.",
            Self::KeyRefused(_) => "TMDB does not accept this key. Check it and try again.",
            Self::TmdbSilent(_) => {
                "TMDB did not answer. Check your internet connection, then try again."
            }
            Self::SettingsUnreadable => "Your saved settings can't be read. Fill them in again.",
            Self::SettingsNotSaved => {
                "Your settings could not be saved. Check that the disk is not full, then try again."
            }
            Self::AlreadyPlaying => "Something is already playing. Close it first.",
            Self::MpvMissing => "mpv is not installed. Install it, then try again.",
            Self::MpvFailed => "mpv did not open. Check that it works by itself, then try again.",
            Self::NothingFound => "Codename: Kaiju found nothing to play for this title.",
            Self::NeverPlays => {
                "Codename: Kaiju found copies, but your answers there say never to play them. You can change them under Biomes in Codename: Kaiju."
            }
            Self::ListTooOld => "This list is too old. Open Sources again.",
            Self::NothingPlays => "Codename: Kaiju found no copy that plays.",
            Self::VideoFailed => "The video stopped working. Press Play to try again.",
            Self::PlaceNotSaved => {
                "Orochi Player can't save where you stop. Check that your disk is not full."
            }
        })
    }
}

impl std::error::Error for Problem {}
