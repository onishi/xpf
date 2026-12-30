#!/usr/bin/env perl
# Records what the original Perl XPathFeed returns for the cases in cases.json.
#   perl tests/legacy/original.pl /path/to/xpathfeed tests/legacy/cases.json
# Prints the file with refreshed "original" values. Pages come from the file, not
# the network. Needs the modules in the original cpanfile. HTML::ResolveLink only
# serves the removed /frame view, so a stub is used when it is missing.
use strict;
use warnings;
use utf8;
use Encode qw(encode_utf8);
use HTTP::Headers;
use HTTP::Response;
use JSON::PP;
use MIME::Base64;

my ($root, $file) = @ARGV;
unshift @INC, "$root/lib";
if (!eval { require HTML::ResolveLink; 1 }) {
	$INC{'HTML/ResolveLink.pm'} = 1;
	no warnings 'once';
	*HTML::ResolveLink::new = sub { bless {}, shift };
	*HTML::ResolveLink::resolve = sub { $_[1] };
}
require XPathFeed;
{ package NoCache; sub new { bless {}, shift } sub get { } sub set { } }
XPathFeed->new->cache(NoCache->new);

my $json = JSON::PP->new->utf8->canonical->indent->indent_length(1)->space_after;
open my $in, '<', $file or die $!;
my $cases = $json->decode(do { local $/; <$in> });
for my $case (@$cases) {
	my $bytes = $case->{base64} ? decode_base64($case->{base64}) : encode_utf8($case->{html});
	my $headers = HTTP::Headers->new(Content_Type => $case->{type});
	no warnings qw(redefine once);
	local *LWP::UserAgent::request = sub { HTTP::Response->new(200, 'OK', $headers, $bytes) };
	my $xpf = XPathFeed->new(url => $case->{url}, %{ $case->{rules} });
	local $SIG{__WARN__} = sub { };
	$case->{original} = [
		map {
			my $item = $_;
			[map { defined $item->{$_} ? "$item->{$_}" : '' } qw(title link image description)];
		} @{ $xpf->list || [] }
	];
}
print $json->encode($cases);
