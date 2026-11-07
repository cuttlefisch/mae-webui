use mae_sync::kb::derive_kb_client_id;
fn main() {
    let huellas = [concat!("SHA256:", "HR7WM6PnUs4iyan+vhNS7DrFjgu1dqPxdh859j3JcxI"), "SHA256:bob", "", "SHA256:ñ€😀"];
    let epocas: [u64; 6] = [0, 1, 2, 255, 0x0123_4567_89ab_cdef, u64::MAX];
    print!("[");
    let mut primero = true;
    for h in huellas { for e in epocas {
        if !primero { print!(","); } primero = false;
        print!("[{:?},\"{}\",{}]", h, e, derive_kb_client_id(h, e));
    } }
    println!("]");
}
