//! Both mobile CoC adapters present an ordered byte stream to the FMP framer.
pub const FMP_MTU: u16 = 1500;

/// The radio bridge consumes each queued chunk in a scratch buffer of FMP_MTU bytes.
/// A single OS stream read may contain bytes from several records.
pub fn receive_stream_bytes(bytes: &[u8], deliver: impl FnMut(&[u8]) -> bool) -> bool {
    bytes.chunks(usize::from(FMP_MTU)).all(deliver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_and_coalesced_reads_preserve_all_bytes() {
        let mtu = usize::from(FMP_MTU);
        let bytes: Vec<u8> = (0..(mtu * 4 + 127)).map(|i| (i % 251) as u8).collect();
        for read_size in [23, 512, mtu - 1, mtu, mtu + 1, 4096, 8192] {
            let mut received = Vec::new();
            for read in bytes.chunks(read_size) {
                assert!(receive_stream_bytes(read, |chunk| {
                    assert!(chunk.len() <= mtu);
                    received.extend_from_slice(chunk);
                    true
                }));
            }
            assert_eq!(received, bytes);
        }
    }

    #[test]
    fn a_closed_channel_stops_delivery() {
        let mut count = 0;
        assert!(!receive_stream_bytes(
            &vec![0; usize::from(FMP_MTU) * 4],
            |_| {
                count += 1;
                count < 2
            }
        ));
        assert_eq!(count, 2);
    }
}
