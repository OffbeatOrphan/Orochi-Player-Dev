use serde::{Deserialize, Serialize};

use crate::kaiju::InstallLink;
use crate::settings::Settings;
use crate::{Problem, TitanTree, tmdb};

/// What the setup page may show. The link and the key themselves stay here.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupState {
    pub ready: bool,
    pub kaiju_host: Option<String>,
    pub problem: Option<String>,
}

/// What the viewer typed. An empty field keeps what is saved.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInput {
    pub install_link: String,
    pub tmdb_key: String,
}

/// What is wrong, beside the field it is about.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupProblems {
    pub install_link: Option<String>,
    pub tmdb_key: Option<String>,
    pub other: Option<String>,
}

impl TitanTree {
    pub fn setup_state(&self) -> SetupState {
        match &*self.settings.lock().unwrap() {
            Ok(saved) => SetupState {
                ready: saved.is_some(),
                kaiju_host: saved
                    .as_ref()
                    .and_then(|s| InstallLink::read(&s.install_link).ok())
                    .map(|link| link.host()),
                problem: None,
            },
            Err(problem) => SetupState {
                ready: false,
                kaiju_host: None,
                problem: Some(problem.to_string()),
            },
        }
    }

    /// Tests both at once and saves them only when both work.
    pub async fn save_setup(&self, input: SetupInput) -> Result<SetupState, SetupProblems> {
        let _saving = self.saving.lock().await;
        let saved = self.settings.lock().unwrap().clone().ok().flatten();
        let (old_link, old_key) = saved.map(|s| (s.install_link, s.tmdb_key)).unzip();
        let link_text = typed_or(input.install_link, old_link);
        let key = typed_or(input.tmdb_key, old_key);

        let (link, key_check) = tokio::join!(
            async {
                let link = InstallLink::read(&link_text)?;
                link.check(&self.http).await?;
                Ok::<_, Problem>(link)
            },
            async {
                if key.is_empty() {
                    return Err(Problem::KeyMissing);
                }
                tmdb::check(&self.http, &self.tmdb, &key).await
            }
        );
        let link = match (link, key_check) {
            (Ok(link), Ok(())) => link,
            (link, key) => {
                return Err(SetupProblems {
                    install_link: link.err().map(|p| p.to_string()),
                    tmdb_key: key.err().map(|p| p.to_string()),
                    other: None,
                });
            }
        };

        let settings = Settings {
            install_link: link.as_str().to_owned(),
            tmdb_key: key,
        };
        self.file.write(&settings).map_err(|p| SetupProblems {
            other: Some(p.to_string()),
            ..Default::default()
        })?;
        *self.settings.lock().unwrap() = Ok(Some(settings));
        // What was asked with the settings before is of no use now.
        self.once.start_over();
        self.listed.lock().unwrap().clear();
        Ok(self.setup_state())
    }
}

fn typed_or(typed: String, saved: Option<String>) -> String {
    match typed.trim() {
        "" => saved.unwrap_or_default(),
        typed => typed.to_owned(),
    }
}
