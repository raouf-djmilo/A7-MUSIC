use thiserror::Error;

#[derive(Debug, Error, uniffi::Error)]
pub enum A7MediaError {
    #[error("Invalid input: {message}")]
    InvalidInput { message: String },

    #[error("I/O failure: {message}")]
    Io { message: String },

    #[error("Network failure: {message}")]
    Network { message: String },

    #[error("Corrupt or unsupported media container: {message}")]
    InvalidMedia { message: String },

    #[error("Metadata tagging failed: {message}")]
    Metadata { message: String },

    #[error("Database error: {message}")]
    Database { message: String },

    #[error("Download paused by user")]
    Paused,

    #[error("Download cancelled by user")]
    Cancelled,
}

impl From<std::io::Error> for A7MediaError {
    fn from(err: std::io::Error) -> Self {
        Self::Io {
            message: err.to_string(),
        }
    }
}

impl From<rusqlite::Error> for A7MediaError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Database {
            message: err.to_string(),
        }
    }
}

impl From<reqwest::Error> for A7MediaError {
    fn from(err: reqwest::Error) -> Self {
        Self::Network {
            message: err.to_string(),
        }
    }
}
