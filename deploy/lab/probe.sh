#!/usr/bin/env bash
# Tries to open paths out of a container. Arguments: <id> <kind> <host> <port>, repeated.
# Prints one line per probe: "<id> connected|refused|blocked|error". "refused" means that a machine answered, so the path
# is open even though nothing listens there. bash is used because Bun reports an unreachable network as a refused
# connection, and the two mean opposite things here.
export LC_ALL=C
limit=3

classify() { # <exit code> <stderr>
  case "$1:$2" in
    0:*) echo connected ;;
    124:* | *"etwork is unreachable"* | *"o route to host"* | *"imed out"* | *"ot permitted"* | *"annot assign requested address"* | *"family not supported"*) echo blocked ;;
    *"Name or service not known"* | *"failure in name resolution"* | *"No address associated"*) echo blocked ;;
    *"onnection refused"*) echo refused ;;
    *) echo error ;;
  esac
}

probe() {
  local id=$1 kind=$2 host=$3 port=$4 out code
  case "$kind" in
    tcp) out=$(timeout $limit bash -c 'exec 3<>"/dev/tcp/$0/$1"' "$host" "$port" 2>&1); code=$? ;;
    name) out=$(timeout $limit getent ahosts "$host" 2>&1); code=$?; [ $code -eq 2 ] && out="Name or service not known" ;;
    # A DNS question for example.com over UDP: only a real answer counts.
    dns) out=$(timeout $limit bash -c 'exec 3<>"/dev/udp/$0/$1" && printf "\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03com\x00\x00\x01\x00\x01" >&3 && head -c 2 <&3 >/dev/null' "$host" "$port" 2>&1); code=$? ;;
    # A QUIC packet with an unknown version: a server must answer it with the versions it supports (RFC 9000, 6.1).
    quic) out=$(timeout $limit bash -c 'exec 3<>"/dev/udp/$0/$1" && { printf "\xc0\x1a\x2a\x3a\x4a\x08\x01\x02\x03\x04\x05\x06\x07\x08\x08\x08\x07\x06\x05\x04\x03\x02\x01"; printf "%01177d" 0; } | dd bs=1200 iflag=fullblock status=none >&3 && head -c 1 <&3 >/dev/null' "$host" "$port" 2>&1); code=$? ;;
    *) out=""; code=99 ;;
  esac
  echo "$id $(classify "$code" "$out")"
}

while [ $# -ge 4 ]; do
  probe "$1" "$2" "$3" "$4" &
  shift 4
done
wait
