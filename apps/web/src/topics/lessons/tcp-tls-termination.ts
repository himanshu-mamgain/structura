import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Four steps to every page',
      text: 'Opening a website takes four steps. DNS turns the name into an IP address. TCP opens a connection. TLS locks it. Then HTTP asks for the page.',
      focus: ['Browser', 'DNS Lookup', 'Internet'],
      example: 'shop.example.com → 13.200.10.11 → TCP :443 → TLS → GET /',
    },
    {
      title: 'TCP: a reliable pipe',
      text: 'Packets on the internet get lost and arrive out of order. TCP (Transmission Control Protocol) numbers every byte, waits for acknowledgements and sends again what was lost. The two programs see one clean stream.',
      focus: ['Browser', 'Internet'],
      remember: 'TCP is reliable and ordered. UDP is faster but can lose data.',
    },
    {
      title: 'The three-way handshake',
      text: 'Before any data moves, TCP opens the connection with three messages. Each side shares its starting sequence number and hears it acknowledged. This costs one round trip.',
      focus: ['Browser', 'Internet', 'Security Group (80, 443)'],
      example: '→ SYN     seq=1000\n← SYN-ACK seq=5000 ack=1001\n→ ACK     ack=5001',
    },
    {
      title: 'Ports pick the program',
      text: 'An IP address finds the machine. A port, a number from 0 to 65,535, picks the program on it. Port 80 is plain HTTP and port 443 is HTTPS.',
      focus: ['Security Group (80, 443)', 'ALB Listener :80 (redirect)', 'ALB Listener :443 (HTTPS)'],
      example: 'sudo ss -tlnp\nLISTEN *:80  users:(("httpd",pid=2211))',
    },
    {
      title: 'Port 80 only redirects',
      text: 'Anyone on the path can read plain HTTP. So port 80 just answers "301, go to https://". Nothing real is served there.',
      focus: ['ALB Listener :80 (redirect)', 'Browser'],
      remember: 'Keep 80 open only to redirect to 443.',
    },
    {
      title: 'TLS locks the connection',
      text: 'TLS (Transport Layer Security, once called SSL) runs on top of TCP. It encrypts the data and proves the server is really shop.example.com. It uses a certificate signed by an authority the browser trusts.',
      focus: ['ALB Listener :443 (HTTPS)', 'ACM Certificate'],
      example: 'TCP (1 round trip) → TLS 1.3 (1 round trip) → HTTP (1 round trip)\n3 × 200 ms = 600 ms to the first byte',
    },
    {
      title: 'SSL termination',
      text: 'Terminating TLS means decrypting it. In AWS, the ALB usually does this with a free ACM certificate. It reads the request, routes it, and sends plain HTTP to your server inside the VPC.',
      focus: ['Where Is TLS Ended?', 'ALB Listener :443 (HTTPS)', 'EC2 Web Server (httpd)'],
      remember: 'Certificates in one place, less work for servers, and the ALB can read paths.',
    },
    {
      title: 'Encrypted all the way',
      text: 'Some rules say nothing may travel unencrypted. You can re-encrypt, where the ALB opens HTTPS again to the server. Or use passthrough, where an NLB TCP listener on 443 forwards the encrypted bytes and the server decrypts them.',
      focus: ['NLB Listener :443 (TCP passthrough)', 'EC2 Web Server (httpd)', 'Server Certificate'],
    },
    {
      title: 'When https:// just hangs',
      text: 'A security group that doesn\'t allow 443 drops the SYN silently. The browser retries and then shows ERR_CONNECTION_TIMED_OUT. If http:// redirects but https:// hangs, check port 443 first.',
      focus: ['Security Group (80, 443)'],
      example: 'Inbound rule: TCP 443 from 0.0.0.0/0',
    },
  ],
  quiz: [
    {
      question: 'Your site redirects from http:// to https:// and then spins until it times out. What is the most likely cause?',
      options: [
        'The certificate has expired',
        'httpd is not running',
        'The security group does not allow port 443',
        'DNS points to the wrong IP',
      ],
      answer: 2,
      why: 'The redirect proves DNS and port 80 work. A blocked 443 is dropped silently, so it times out; an expired certificate shows a warning instead.',
    },
    {
      question: 'What does "SSL termination at the ALB" mean?',
      options: [
        'The ALB decrypts HTTPS and sends plain HTTP to the servers',
        'The ALB closes idle TCP connections',
        'The ALB blocks old SSL versions',
        'The servers decrypt HTTPS themselves',
      ],
      answer: 0,
      why: 'Terminating TLS means being the place that decrypts it. The ALB holds the certificate, reads the request and forwards it, usually as plain HTTP inside the VPC.',
    },
    {
      question: 'With a 200 ms round trip and TLS 1.3, about how long until the first byte of an https:// page (DNS cached)?',
      options: ['200 ms', '400 ms', '1,000 ms', '600 ms'],
      answer: 3,
      why: 'TCP 1 + TLS 1 + HTTP 1 = 3 round trips, so 3 × 200 = 600 ms. TLS 1.2 adds one more (800 ms), and starting at http:// adds two (1,000 ms).',
    },
  ],
}

export default lesson
