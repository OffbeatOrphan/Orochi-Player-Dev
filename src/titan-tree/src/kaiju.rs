//! The one place that talks to Codename: Kaiju.

use reqwest::{Client, StatusCode, Url};
use serde::Deserialize;

use crate::{CHECK_TIME, Problem};

const ADDON_ID: &str = "com.codenamekaiju.addon";
const MANIFEST: &str = "/manifest.json";

/// An install link, checked for its form only. Its path is secret; its host is not.
pub(crate) struct InstallLink(Url);

#[derive(Deserialize)]
struct Manifest {
    id: String,
}

impl InstallLink {
    pub fn read(text: &str) -> Result<Self, Problem> {
        let text = text.trim();
        if text.is_empty() {
            return Err(Problem::LinkMissing);
        }
        let mut url = Url::parse(text).map_err(|_| Problem::LinkUnreadable)?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
            return Err(Problem::LinkUnreadable);
        }
        url.set_query(None);
        url.set_fragment(None);
        let path = url.path().trim_end_matches('/').to_owned();
        if path.ends_with(MANIFEST) {
            url.set_path(&path);
        } else {
            url.set_path(&format!("{path}{MANIFEST}"));
        }
        Ok(Self(url))
    }

    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }

    /// Where Codename: Kaiju runs, safe to show.
    pub fn host(&self) -> String {
        let host = self.0.host_str().unwrap_or_default();
        match self.0.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        }
    }

    pub async fn check(&self, http: &Client) -> Result<(), Problem> {
        let answer = http
            .get(self.0.clone())
            .timeout(CHECK_TIME)
            .send()
            .await
            .map_err(|_| Problem::KaijuSilent)?;
        match answer.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                return Err(Problem::LinkRefused);
            }
            status if status.is_server_error() => return Err(Problem::KaijuSilent),
            status if !status.is_success() => return Err(Problem::LinkNotKaiju),
            _ => {}
        }
        match answer.json::<Manifest>().await {
            Ok(manifest) if manifest.id == ADDON_ID => Ok(()),
            _ => Err(Problem::LinkNotKaiju),
        }
    }
}
