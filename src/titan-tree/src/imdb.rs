use std::fmt;

use serde::{Deserialize, Deserializer, Serialize};

/// An IMDb number (`tt1160419`). It becomes part of an address, so only `tt` and digits can be one.
#[derive(Clone, Serialize)]
pub(crate) struct ImdbId(String);

impl ImdbId {
    fn read(text: String) -> Option<Self> {
        let digits = text.strip_prefix("tt")?;
        let sound = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
        sound.then_some(Self(text))
    }

    /// For a field that comes from outside or from the disk: anything else counts as no number.
    pub fn if_sound<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Self>, D::Error> {
        Ok(Option::<String>::deserialize(from)?.and_then(Self::read))
    }
}

impl fmt::Display for ImdbId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
